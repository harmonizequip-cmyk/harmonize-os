// Função "alertas" (Supabase Edge Function): manda os avisos do Harmonize
// para os celulares inscritos (web push).
//
// Quem chama:
//   - o relógio do banco (pg_cron), com o cabeçalho x-alerta-segredo:
//       { "tipo": "resumo" }  7h30, resumo do dia
//       { "tipo": "vespera" } 18h, reservas de amanhã (só envia se houver) e
//                             um aviso por cliente ainda sem pedido de confirmação
//       { "tipo": "domingo" } domingo 19h, fechamento da semana e lembrete do backup
//   - o botão "Enviar aviso de teste" em Configurações, com o login de quem
//     está no app: { "tipo": "teste" } manda só para os aparelhos dessa pessoa.
//
// Roda como service_role (lê o banco sem RLS). Os segredos ficam no cofre do
// banco e chegam pela função alertas_segredos(), que só service_role executa.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";
import { dataBr, linkWhatsApp, mensagemCobranca, mensagemTaxa, reais } from "./mensagens.ts";
import { alertasDaFilaPelosDados, avisosCelularDaFila, type DadosFilaAlerta } from "./fila-alertas.ts";

const VAPID_PUBLIC = "BHKPTBT935k49O-6dnrhtF9lwBDNnKU5k45Jl20NiHFa5oxrJESXamLGBIQI6oWH3mjr8Ah2uekyQXUg2-d3UNA";
const SITE = "https://harmonize-os.vercel.app";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

interface Aviso {
  title: string;
  body: string;
  url: string;
  tag: string;
  // Até 2 botões no próprio aviso (ex: "Cobrar no WhatsApp", "Ver pendências").
  actions?: { action: string; title: string; url: string }[];
}

const umDe = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));

const EQUIP: Record<string, string> = { hipro_1: "HIPRO 1", hipro_2: "HIPRO 2" };

function diasEntre(de: string, ate: string): number {
  return Math.round((new Date(ate + "T12:00:00Z").getTime() - new Date(de + "T12:00:00Z").getTime()) / 86400000);
}

function somarDias(iso: string, dias: number): string {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

// O botão de teste chama do navegador (outro endereço), então a resposta
// precisa liberar o app a ler o resultado.
const CORS = {
  "Access-Control-Allow-Origin": SITE,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

// `soComecando`: só o que começa no dia (aviso da véspera). Locação de vários
// dias que já está com a cliente não pede para separar o equipamento de novo
// (pedido do dono, 15/12/2026: o Dr. Eduardo ficou com o HIPRO de 15 a 16 e o
// aviso das 18h do dia 15 dizia "Amanhã: separe o equipamento").
async function reservasDoDia(dia: string, soComecando = false) {
  let consulta = admin
    .from("calendar_events")
    .select("event_type, date_start, date_end, clients(name, city)")
    .in("event_type", ["hipro_1", "hipro_2"])
    .neq("status", "cancelada")
    .eq("is_test", false)
    .gte("date_end", dia);
  consulta = soComecando ? consulta.eq("date_start", dia) : consulta.lte("date_start", dia);
  const { data } = await consulta.order("event_type");
  return (data ?? []).map((e: any) => {
    const c = umDe<any>(e.clients);
    const base = `${EQUIP[e.event_type] ?? e.event_type}: ${c?.name ?? "sem cliente"}${c?.city ? " (" + c.city + ")" : ""}`;
    // No resumo do dia, locação que já começou antes diz que o HIPRO continua com ela.
    if (e.date_start < dia) {
      const fim = e.date_end === dia ? "último dia" : `até ${e.date_end.slice(8, 10)}/${e.date_end.slice(5, 7)}`;
      return `${base}, continua com ela (${fim})`;
    }
    return base;
  });
}

async function montarResumo(hoje: string): Promise<Aviso> {
  const reservas = await reservasDoDia(hoje);

  const { data: situacoes } = await admin.from("rentals_situacao_pagamento").select("rental_id, saldo").gt("saldo", 0);
  const ids = (situacoes ?? []).map((s: any) => s.rental_id);
  let aReceber = 0;
  const clientes = new Set<string>();
  if (ids.length) {
    const { data: locacoes } = await admin
      .from("rentals_contabilizaveis")
      .select("id, client_id, event_date, event_date_end")
      .in("id", ids);
    const saldo = new Map((situacoes ?? []).map((s: any) => [s.rental_id, Number(s.saldo)]));
    for (const r of locacoes ?? []) {
      if ((r.event_date_end ?? r.event_date) < hoje) {
        aReceber += saldo.get(r.id) ?? 0;
        if (r.client_id) clientes.add(r.client_id);
      }
    }
  }

  const { count: atrasadas } = await admin
    .from("tasks")
    .select("id", { count: "exact", head: true })
    .eq("status", "pendente")
    .eq("is_test", false)
    .lt("due_date", hoje);

  const linhas = [
    reservas.length ? `Hoje: ${reservas.join("; ")}` : "Hoje: nenhuma reserva",
    aReceber > 0 ? `A receber vencido: ${reais(aReceber)} (${clientes.size} ${clientes.size === 1 ? "cliente" : "clientes"})` : "Ninguém devendo",
    (atrasadas ?? 0) > 0 ? `${atrasadas} ${atrasadas === 1 ? "tarefa atrasada" : "tarefas atrasadas"}` : "Tarefas em dia",
  ];
  return {
    title: "Harmonize · seu dia",
    body: linhas.join("\n"),
    url: "/dashboard",
    tag: "resumo",
    actions: [
      { action: "ver", title: "Ver pendências", url: "/pendencias" },
      // Com tarefa atrasada, o segundo botão abre a fila nas Tarefas.
      ...((atrasadas ?? 0) > 0 ? [{ action: "fila", title: "Atacar tarefas", url: "/tarefas?fila=1" }] : []),
    ],
  } as Aviso;
}

// Uma por cliente de amanhã que ainda não recebeu o pedido de confirmação.
// O botão abre a Agenda com a mensagem pronta; é lá que o envio fica
// registrado (registrar_pedido_confirmacao), como no botão da própria Agenda.
const MAX_CONFIRMACOES = 4;

async function confirmacoesDeAmanha(hoje: string): Promise<Aviso[]> {
  const amanha = somarDias(hoje, 1);
  const { data } = await admin
    .from("calendar_events")
    .select("id, event_type, clients(name, city)")
    .in("event_type", ["hipro_1", "hipro_2"])
    .neq("status", "cancelada")
    .eq("is_test", false)
    .eq("confirmed", false)
    .is("confirmation_message_sent_at", null)
    .not("client_id", "is", null)
    .eq("date_start", amanha)
    .order("created_at", { ascending: true })
    .limit(MAX_CONFIRMACOES);
  return (data ?? []).map((e: any) => {
    const c = umDe<any>(e.clients);
    const url = `/agenda?confirmar=${e.id}`;
    return {
      title: `Confirmar com ${c?.name ?? "a cliente"}`,
      body: `${EQUIP[e.event_type] ?? e.event_type} amanhã${c?.city ? " em " + c.city : ""}. Toque para mandar a mensagem de confirmação.`,
      url,
      tag: `confirmar-${e.id}`,
      actions: [{ action: "confirmar", title: "Mandar confirmação", url }],
    };
  });
}

// Dia livre (os dois HIPROs sem nada, fora domingo, mesma regra da imagem de
// datas disponíveis) nos próximos 7 dias. Só às segundas e quintas, para não
// virar ruído: quase toda semana tem dia livre.
const DIAS_DO_AVISO_LIVRE = [1, 4];
const NOMES_DIA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

async function avisoDiasLivres(hoje: string): Promise<Aviso | null> {
  if (!DIAS_DO_AVISO_LIVRE.includes(new Date(hoje + "T12:00:00Z").getUTCDay())) return null;
  const inicio = somarDias(hoje, 1);
  const fim = somarDias(hoje, 7);
  const { data } = await admin
    .from("calendar_events")
    .select("date_start, date_end")
    .in("event_type", ["hipro_1", "hipro_2"])
    .neq("status", "cancelada")
    .eq("is_test", false)
    .lte("date_start", fim)
    .gte("date_end", inicio);
  const ocupados = new Set<string>();
  for (const e of data ?? []) {
    for (let d = e.date_start; d <= e.date_end; d = somarDias(d, 1)) ocupados.add(d);
  }
  // HIPRO bloqueado (manutenção, recesso) também conta como ocupado.
  const { data: bloqueios } = await admin
    .from("bloqueios_equipamento")
    .select("data_inicio, data_fim")
    .lte("data_inicio", fim)
    .gte("data_fim", inicio);
  for (const b of bloqueios ?? []) {
    for (let d = b.data_inicio; d <= b.data_fim; d = somarDias(d, 1)) ocupados.add(d);
  }
  const livres: string[] = [];
  for (let d = inicio; d <= fim; d = somarDias(d, 1)) {
    if (new Date(d + "T12:00:00Z").getUTCDay() !== 0 && !ocupados.has(d)) livres.push(d);
  }
  if (!livres.length) return null;
  const nomes = livres.map((d) => `${NOMES_DIA[new Date(d + "T12:00:00Z").getUTCDay()]} ${dataBr(d).slice(0, 5)}`);
  return {
    title: livres.length === 1 ? `Dia livre: ${nomes[0]}` : `${livres.length} dias livres nos próximos 7 dias`,
    body: (livres.length === 1 ? "Os dois HIPROs estão livres." : nomes.join(", ") + ".") + " Mande as datas para os leads.",
    url: "/agenda?acao=datas",
    tag: "dias-livres",
    actions: [{ action: "datas", title: "Gerar imagem das datas", url: "/agenda?acao=datas" }],
  };
}

// Agenda por mês, em duas rodadas: dia 20 abre o mês seguinte inteiro e,
// 15 dias depois (dia 5), vai a atualização do mesmo mês com as datas que
// sobraram, só para quem ainda não agendou. O aviso abre o assistente já com
// a pergunta; ele separa as clientes, escreve as mensagens e junta a imagem.
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
function avisoAgendaDoMes(hoje: string): Aviso | null {
  const dia = Number(hoje.slice(8, 10));
  const mesAtual = Number(hoje.slice(5, 7)) - 1;
  let pergunta: string, title: string, body: string;
  if (dia === 20) {
    const mes = MESES[(mesAtual + 1) % 12];
    pergunta = `Manda a abertura da agenda de ${mes}`;
    title = `Hora de abrir a agenda de ${mes}`;
    body = "O assistente separa quem ainda não agendou, escreve uma mensagem diferente para cada uma e junta a imagem do mês.";
  } else if (dia === 5) {
    const mes = MESES[mesAtual];
    pergunta = `Manda a atualização da agenda de ${mes} para quem ainda não agendou`;
    title = `Atualização da agenda de ${mes}`;
    body = "15 dias depois da abertura: as datas que sobraram, só para quem ainda não agendou.";
  } else return null;
  const url = `/assistente?auto=1&pergunta=${encodeURIComponent(pergunta)}`;
  return { title, body, url, tag: `agenda-mes-${hoje}`, actions: [{ action: "agenda", title: "Montar os envios", url }] };
}

// Domingo à noite: o que aconteceu de segunda a domingo, comparado com a
// semana anterior, e quanto falta para as contas fixas do mês.
async function montarSemana(hoje: string): Promise<Aviso> {
  const ini = somarDias(hoje, -6);
  const iniAnt = somarDias(hoje, -13);
  const fimAnt = somarDias(hoje, -7);

  const faturado = async (de: string, ate: string) => {
    const { data } = await admin
      .from("rentals_contabilizaveis")
      .select("calculated_value")
      .gte("event_date", de)
      .lte("event_date", ate);
    return { total: (data ?? []).reduce((s: number, r: any) => s + Number(r.calculated_value ?? 0), 0), qtd: (data ?? []).length };
  };
  // Recebido = pagamentos de locação + taxas de reserva pagas na semana (fica de
  // fora o que não é de cliente, como devolução de empréstimo).
  const recebido = async (de: string, ate: string) => {
    const { data: pags } = await admin
      .from("rental_payments")
      .select("valor, rentals!inner(is_test, status)")
      .eq("rentals.is_test", false)
      .neq("rentals.status", "cancelada")
      .gte("data", de)
      .lte("data", ate);
    const { data: taxas } = await admin
      .from("calendar_events")
      .select("transactions!calendar_events_taxa_transaction_id_fkey!inner(amount, date)")
      .eq("is_test", false)
      .eq("taxa_status", "paga")
      .gte("transactions.date", de)
      .lte("transactions.date", ate);
    const somaPags = (pags ?? []).reduce((s: number, p: any) => s + Number(p.valor ?? 0), 0);
    const somaTaxas = (taxas ?? []).reduce((s: number, e: any) => s + Number(umDe<any>(e.transactions)?.amount ?? 0), 0);
    return somaPags + somaTaxas;
  };

  const [sem, ant, rec] = await Promise.all([faturado(ini, hoje), faturado(iniAnt, fimAnt), recebido(ini, hoje)]);

  const { data: situacoes } = await admin.from("rentals_situacao_pagamento").select("rental_id, saldo").gt("saldo", 0);
  let aReceber = 0;
  const ids = (situacoes ?? []).map((x: any) => x.rental_id);
  if (ids.length) {
    const { data: locs } = await admin.from("rentals_contabilizaveis").select("id, event_date, event_date_end").in("id", ids);
    const saldo = new Map((situacoes ?? []).map((x: any) => [x.rental_id, Number(x.saldo)]));
    // Vencido = último dia antes de hoje (mesma regra do resumo das 7h30 e de Pendências).
    for (const r of locs ?? []) if ((r.event_date_end ?? r.event_date) < hoje) aReceber += saldo.get(r.id) ?? 0;
  }

  // Contas fixas do negócio (Configurações) contra a sobra das locações do
  // mês, a mesma conta do quadro "Este mês" do Dashboard. As pessoais ficam
  // no Financeiro pessoal.
  const { data: cfg } = await admin.from("settings").select("despesas_fixas").eq("id", true).maybeSingle();
  const fixas = (Array.isArray(cfg?.despesas_fixas) ? cfg!.despesas_fixas : []).reduce(
    (s: number, d: any) => s + (d?.tipo !== "pessoal" && Number(d?.valor) > 0 ? Number(d.valor) : 0),
    0
  );
  let linhaFixas: string | null = null;
  if (fixas > 0) {
    const { data: lucros } = await admin
      .from("rentals_lucro")
      .select("lucro_liquido")
      .gte("event_date", hoje.slice(0, 8) + "01")
      .lte("event_date", hoje);
    const sobra = (lucros ?? []).reduce((s: number, l: any) => s + Number(l.lucro_liquido ?? 0), 0);
    linhaFixas = sobra >= fixas ? `Contas fixas do mês cobertas (sobra ${reais(sobra - fixas)})` : `Faltam ${reais(fixas - sobra)} para as contas fixas do mês`;
  }

  const variacao =
    ant.total > 0
      ? ` (${sem.total >= ant.total ? "+" : ""}${Math.round(((sem.total - ant.total) / ant.total) * 100)}% sobre a semana anterior)`
      : "";
  const linhas = [
    `Faturado: ${reais(sem.total)} em ${sem.qtd} ${sem.qtd === 1 ? "locação" : "locações"}${variacao}`,
    `Recebido: ${reais(rec)}`,
    aReceber > 0 ? `A receber: ${reais(aReceber)}` : "Ninguém devendo",
    ...(linhaFixas ? [linhaFixas] : []),
  ];
  return {
    title: "Fechamento da semana",
    body: linhas.join("\n"),
    url: "/dashboard",
    tag: "semana",
    actions: [{ action: "ver", title: "Ver pendências", url: "/pendencias" }],
  };
}

const AVISO_BACKUP: Aviso = {
  title: "Hora do backup da semana",
  body: "Toque, gere o arquivo e escolha Google Drive para guardar.",
  url: "/configuracoes?acao=backup",
  tag: "backup",
  actions: [{ action: "backup", title: "Fazer backup", url: "/configuracoes?acao=backup" }],
};

async function montarVespera(hoje: string): Promise<Aviso | null> {
  const amanha = somarDias(hoje, 1);
  const reservas = await reservasDoDia(amanha, true);
  if (!reservas.length) return null;
  return {
    title: `Amanhã: ${reservas.length} ${reservas.length === 1 ? "reserva" : "reservas"}`,
    body: reservas.join("\n") + "\nSepare o equipamento e confirme o endereço.",
    url: "/agenda",
    tag: "vespera",
  };
}


// Avisos por acontecimento, enviados junto com o resumo das 7h30. Cada um é um
// aviso separado, com a tela certa (e o WhatsApp da cliente, quando é cobrança).
const DIAS_DE_COBRANCA = [3, 7, 15];
const MAX_AVISOS_EXTRAS = 6;

async function avisosDoDia(hoje: string): Promise<Aviso[]> {
  const avisos: Aviso[] = [];

  // 1. Locação de vários dias que termina hoje: buscar o equipamento.
  const { data: fins } = await admin
    .from("calendar_events")
    .select("id, event_type, date_start, date_end, clients(name, city)")
    .in("event_type", ["hipro_1", "hipro_2"])
    .neq("status", "cancelada")
    .eq("is_test", false)
    .eq("date_end", hoje)
    .lt("date_start", hoje)
    .order("date_start", { ascending: true });
  for (const e of fins ?? []) {
    const c = umDe<any>((e as any).clients);
    avisos.push({
      title: `Buscar o ${EQUIP[(e as any).event_type] ?? "equipamento"} hoje`,
      body: `Último dia da locação de ${c?.name ?? "cliente"}${c?.city ? " (" + c.city + ")" : ""}, iniciada em ${dataBr((e as any).date_start)}.`,
      url: "/agenda",
      tag: `fim-${(e as any).id}`,
    });
  }

  // 2. Cobrança: cliente com locação vencida há 3, 7 ou 15 dias.
  const { data: situacoes } = await admin.from("rentals_situacao_pagamento").select("rental_id, saldo").gt("saldo", 0);
  const saldo = new Map((situacoes ?? []).map((s: any) => [s.rental_id, Number(s.saldo)]));
  if (saldo.size) {
    const { data: locacoes } = await admin
      .from("rentals_contabilizaveis")
      .select("id, client_id, event_date, event_date_end")
      .in("id", Array.from(saldo.keys()));
    const porCliente = new Map<string, { data: string; saldo: number; dias: number }[]>();
    for (const r of locacoes ?? []) {
      const fim = r.event_date_end ?? r.event_date;
      if (!r.client_id || fim >= hoje) continue;
      const lista = porCliente.get(r.client_id) ?? [];
      lista.push({ data: r.event_date, saldo: saldo.get(r.id) ?? 0, dias: diasEntre(fim, hoje) });
      porCliente.set(r.client_id, lista);
    }
    // Do atraso mais antigo para o mais recente.
    const devedores = Array.from(porCliente.entries())
      .filter(([, l]) => l.some((x) => DIAS_DE_COBRANCA.includes(x.dias)))
      .sort(([, a], [, b]) => Math.max(...b.map((x) => x.dias)) - Math.max(...a.map((x) => x.dias)));
    if (devedores.length) {
      const { data: clientes } = await admin
        .from("clients")
        .select("id, name, whatsapp, treatment, display_name")
        .in("id", devedores.map(([id]) => id));
      const cli = new Map((clientes ?? []).map((c: any) => [c.id, c]));
      for (const [id, lista] of devedores) {
        const c = cli.get(id) ?? { name: "Cliente" };
        const total = lista.reduce((s, l) => s + l.saldo, 0);
        const maisAntigo = Math.max(...lista.map((l) => l.dias));
        const whats = linkWhatsApp(c.whatsapp, mensagemCobranca(c, lista));
        avisos.push({
          title: `Cobrar ${c.name}: ${reais(total)}`,
          body: `Pagamento vencido há ${maisAntigo} ${maisAntigo === 1 ? "dia" : "dias"}.`,
          url: "/pendencias",
          tag: `cobranca-${id}`,
          actions: [
            ...(whats ? [{ action: "whatsapp", title: "Cobrar no WhatsApp", url: whats }] : []),
            { action: "ver", title: "Ver pendências", url: "/pendencias" },
          ],
        });
      }
    }
  }

  // 3. Taxa de reserva que venceu hoje (prazo de Configurações, contado da criação da reserva).
  const { data: cfg } = await admin.from("settings").select("dias_cobranca_taxa").eq("id", true).single();
  const prazo = Number(cfg?.dias_cobranca_taxa ?? 3);
  const { data: taxas } = await admin
    .from("calendar_events")
    .select("id, date_start, taxa_valor, created_at, clients(name, whatsapp, treatment, display_name)")
    .eq("is_test", false)
    .eq("taxa_status", "pendente")
    .neq("status", "cancelada")
    .not("equipment_id", "is", null)
    .gte("date_start", hoje)
    .order("date_start", { ascending: true });
  for (const t of taxas ?? []) {
    const criada = new Date(new Date((t as any).created_at).getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10);
    if (somarDias(criada, prazo) !== hoje) continue;
    const c = umDe<any>((t as any).clients) ?? { name: "Cliente" };
    const valor = Number((t as any).taxa_valor ?? 0);
    const whats = linkWhatsApp(c.whatsapp, mensagemTaxa(c, (t as any).date_start, valor));
    avisos.push({
      title: `Taxa de reserva venceu: ${c.name}`,
      body: `Reserva de ${dataBr((t as any).date_start)}${valor > 0 ? ", " + reais(valor) : ""}. Ainda não paga.`,
      url: "/pendencias#taxas",
      tag: `taxa-${(t as any).id}`,
      actions: [
        ...(whats ? [{ action: "whatsapp", title: "Cobrar no WhatsApp", url: whats }] : []),
        { action: "ver", title: "Ver pendências", url: "/pendencias#taxas" },
      ],
    });
  }

  // 4. Equipamento com volta da manutenção prevista para hoje.
  const { data: manut } = await admin
    .from("equipments")
    .select("id, name")
    .eq("status", "manutencao")
    .eq("status_previsto_fim", hoje);
  for (const m of manut ?? []) {
    avisos.push({
      title: `${(m as any).name} volta da manutenção hoje`,
      body: "Confira se ele já está pronto para as próximas reservas.",
      url: "/equipamentos",
      tag: `manutencao-${(m as any).id}`,
    });
  }

  // 5. Aplicador com a garantia acabando (90% a 100%), só às segundas. Quem
  // já passou da garantia não avisa. Se a view não existir, não avisa nada.
  if (new Date(hoje + "T12:00:00Z").getUTCDay() === 1) {
    const { data: aplic } = await admin
      .from("aplicadores_uso")
      .select("id, nome, disparos, garantia_disparos")
      .eq("ativo", true)
      .not("garantia_disparos", "is", null);
    for (const a of (aplic ?? []) as any[]) {
      const pct = Number(a.disparos) / Number(a.garantia_disparos);
      if (pct < 0.9 || pct >= 1) continue;
      const faltam = Number(a.garantia_disparos) - Number(a.disparos);
      avisos.push({
        title: `${a.nome}: garantia em ${Math.round(pct * 100)}%`,
        body: `Faltam ≈ ${faltam.toLocaleString("pt-BR")} disparos para sair da garantia. Se precisar de revisão coberta, é a hora.`,
        url: "/equipamentos#aplicadores",
        tag: `aplicador-${a.id}`,
      });
    }
  }

  // 6. Revisão anual do HIPRO a 30 dias ou vencida, só às segundas.
  if (new Date(hoje + "T12:00:00Z").getUTCDay() === 1) {
    const { data: revs } = await admin.from("equipments").select("id, code, name, ultima_revisao").not("ultima_revisao", "is", null);
    for (const e of (revs ?? []) as any[]) {
      const [a, m, d] = String(e.ultima_revisao).split("-").map(Number);
      const proxima = `${a + 1}-${String(m).padStart(2, "0")}-${String(m === 2 && d === 29 ? 28 : d).padStart(2, "0")}`;
      const dias = Math.round((Date.parse(proxima + "T12:00:00Z") - Date.parse(hoje + "T12:00:00Z")) / 86400000);
      if (dias > 30) continue;
      avisos.push({
        title: dias < 0 ? `Revisão anual do ${e.name} vencida` : `Revisão anual do ${e.name} em ${dias} ${dias === 1 ? "dia" : "dias"}`,
        body: "Marque o dia com a assistência e trave a agenda em Bloquear período.",
        url: `/equipamentos#revisao-${e.code}`,
        tag: `revisao-${e.id}`,
      });
    }
  }

  // 7. Troca de água do HIPRO (a cada 15 dias): no dia em que vence e, se
  // ficar atrasada, no 3º e 7º dia de atraso e às segundas. Sem nenhuma troca
  // registrada não avisa (o Dashboard pede o registro). Se a tabela ainda não
  // existir (SQL não rodado), a consulta falha e nada é avisado.
  const { data: trocas, error: erroTrocas } = await admin
    .from("manutencoes_equipamento")
    .select("equipment_id, feita_em")
    .eq("tipo", "troca_agua")
    .order("feita_em", { ascending: false })
    .limit(200);
  if (!erroTrocas && trocas?.length) {
    const ultima = new Map<string, string>();
    for (const t of trocas as any[]) if (!ultima.has(t.equipment_id)) ultima.set(t.equipment_id, String(t.feita_em));
    const { data: eqs } = await admin.from("equipments").select("id, code, name").order("code");
    const segunda = new Date(hoje + "T12:00:00Z").getUTCDay() === 1;
    for (const e of (eqs ?? []) as any[]) {
      const feita = ultima.get(e.id);
      if (!feita) continue;
      const vence = somarDias(feita, 15);
      const atraso = Math.round((Date.parse(hoje + "T12:00:00Z") - Date.parse(vence + "T12:00:00Z")) / 86400000);
      if (atraso < 0) continue;
      if (atraso > 0 && atraso !== 3 && atraso !== 7 && !segunda) continue;
      avisos.push({
        title: atraso === 0 ? `Trocar a água do ${e.name} hoje` : `Água do ${e.name} atrasada há ${atraso} ${atraso === 1 ? "dia" : "dias"}`,
        body: "Só água destilada ou deionizada, cerca de 1,5 litro. Depois toque em Troquei a água.",
        url: `/equipamentos#agua-${e.code}`,
        tag: `agua-${e.id}`,
      });
    }
  }

  return avisos.slice(0, MAX_AVISOS_EXTRAS);
}

// Fila de datas (lista de espera): data pedida que ficou livre, data chegando
// sem vaga e data que passou sem vaga. Mesma conta da tela /agenda/fila e do
// Dashboard (fila-alertas.ts é cópia de lib/fila-alertas.ts). Até 3 avisos, um
// por tipo, no resumo das 7h30, todo dia enquanto houver o que fazer. Qualquer
// erro de leitura: não avisa nada da fila (o resto do resumo sai igual).
const JANELA_FILA_DIAS = 180;

async function avisosDaFila(hoje: string): Promise<Aviso[]> {
  try {
    const desde = `${somarDias(hoje, -JANELA_FILA_DIAS)}T00:00:00`;
    const anotacoes: DadosFilaAlerta["anotacoes"] = [];
    for (let de = 0; de < 20000; de += 1000) {
      const { data, error } = await admin
        .from("cliente_anotacoes")
        .select("client_id, texto, created_at, origem")
        .not("origem", "in", "(campanha,indicacao)")
        .gte("created_at", desde)
        .order("created_at")
        .order("id")
        .range(de, de + 999);
      if (error) throw error;
      anotacoes.push(...((data ?? []) as DadosFilaAlerta["anotacoes"]));
      if ((data ?? []).length < 1000) break;
    }
    if (!anotacoes.length) return [];
    const [reservas, pedidos, clientes, eventos, bloqueios] = await Promise.all([
      admin
        .from("calendar_events")
        .select("client_id, created_at, date_start, date_end")
        .in("event_type", ["hipro_1", "hipro_2"])
        .neq("status", "cancelada")
        .eq("is_test", false)
        .not("client_id", "is", null)
        .gte("created_at", desde)
        .limit(3000),
      admin
        .from("pedidos_data")
        .select("client_id, datas, respondido_em")
        .eq("status", "respondido")
        .eq("resposta", "disponivel")
        .gte("respondido_em", desde),
      admin.from("clients").select("id, name, display_name, is_test").in("id", [...new Set(anotacoes.map((a) => a.client_id))]),
      admin
        .from("calendar_events")
        .select("date_start, date_end, event_type")
        .in("event_type", ["hipro_1", "hipro_2"])
        .neq("status", "cancelada")
        .eq("is_test", false)
        .gte("date_start", somarDias(hoje, -62)),
      admin.from("bloqueios_equipamento").select("data_inicio, data_fim").gte("data_fim", hoje),
    ]);
    const falha = reservas.error ?? clientes.error ?? eventos.error ?? bloqueios.error;
    if (falha) throw falha;
    const alertas = alertasDaFilaPelosDados(
      {
        anotacoes,
        reservas: (reservas.data ?? []) as DadosFilaAlerta["reservas"],
        // Sem o SQL dos pedidos de data, segue sem eles (como a tela).
        pedidosLivres: (pedidos.error ? [] : pedidos.data ?? []) as DadosFilaAlerta["pedidosLivres"],
        clientes: (clientes.data ?? []) as DadosFilaAlerta["clientes"],
        eventos: (eventos.data ?? []) as DadosFilaAlerta["eventos"],
        bloqueios: (bloqueios.data ?? []) as DadosFilaAlerta["bloqueios"],
      },
      hoje,
      new Date().toISOString()
    );
    return avisosCelularDaFila(alertas, hoje).map((a) => ({ ...a, actions: [{ action: "fila", title: "Abrir a fila", url: a.url }] }));
  } catch (e) {
    console.error("fila", (e as Error)?.message ?? e);
    return [];
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ erro: "Use POST." }, 405);
  const corpo = await req.json().catch(() => ({}));
  const tipo = String(corpo?.tipo ?? "");

  const { data: seg, error: erroSeg } = await admin.rpc("alertas_segredos").single();
  if (erroSeg || !seg?.vapid_private || !seg?.segredo) return json({ erro: "Segredos dos avisos não configurados." }, 500);
  webpush.setVapidDetails(SITE, VAPID_PUBLIC, seg.vapid_private);

  // Teste: só com o login de quem está no app, e só para os aparelhos dele.
  let somenteUsuario: string | null = null;
  if (tipo === "teste") {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: quem } = await admin.auth.getUser(token);
    if (!quem?.user) return json({ erro: "Entre no app para enviar o teste." }, 401);
    somenteUsuario = quem.user.id;
  } else if (req.headers.get("x-alerta-segredo") !== seg.segredo) {
    return json({ erro: "Não autorizado." }, 401);
  }

  const { data: hojeData } = await admin.rpc("hoje_local");
  const hoje = String(hojeData);

  let avisos: Aviso[] = [];
  if (tipo === "teste") {
    avisos = [{
      title: "Harmonize",
      body: "Avisos ligados neste aparelho. Toque para abrir o app.",
      url: "/dashboard",
      tag: "teste",
      actions: [{ action: "ver", title: "Ver pendências", url: "/pendencias" }],
    }];
  } else if (tipo === "resumo") {
    const livres = await avisoDiasLivres(hoje);
    const agendaMes = avisoAgendaDoMes(hoje);
    avisos = [
      await montarResumo(hoje),
      ...(await avisosDoDia(hoje)),
      ...(await avisosDaFila(hoje)),
      ...(livres ? [livres] : []),
      ...(agendaMes ? [agendaMes] : []),
    ];
  } else if (tipo === "vespera") {
    const v = await montarVespera(hoje);
    avisos = v ? [v, ...(await confirmacoesDeAmanha(hoje))] : [];
  } else if (tipo === "domingo") {
    avisos = [await montarSemana(hoje), AVISO_BACKUP];
  } else return json({ erro: "Tipo de aviso desconhecido." }, 400);

  if (!avisos.length) return json({ enviados: 0, motivo: "nada para avisar" });

  // Só aparelhos de quem usa a Harmonize (ativo, sem ser login de cliente nem só visualização):
  // os avisos trazem nomes de clientes, dívidas e links de cobrança.
  const { data: internos } = await admin
    .from("profiles")
    .select("id")
    .eq("active", true)
    .eq("somente_leitura", false)
    .is("cliente_id", null);
  const idsInternos = (internos ?? []).map((p: any) => p.id as string);
  if (!idsInternos.length) return json({ enviados: 0, motivo: "nenhum usuário ativo" });
  let consulta = admin.from("push_inscricoes").select("id, endpoint, p256dh, auth").in("user_id", idsInternos);
  if (somenteUsuario) consulta = consulta.eq("user_id", somenteUsuario);
  const { data: inscricoes } = await consulta;

  // Histórico das notificações (tela Avisos): uma linha por aviso, não por aparelho.
  // Teste de um usuário só não entra. Sem o SQL do histórico, só não grava.
  if (!somenteUsuario) {
    try {
      await admin.from("notificacoes").insert(
        avisos.map((a) => ({ tipo: `alerta-${tipo}`, titulo: a.title.slice(0, 300), texto: (a.body ?? "").slice(0, 2000), url: a.url ?? null }))
      );
    } catch (e) {
      console.error("historico", (e as Error).message);
    }
  }

  let enviados = 0;
  let removidos = 0;
  const falhas: string[] = [];
  for (const i of inscricoes ?? []) {
    let morto = false;
    // O celular põe o último aviso recebido no topo. Envio de trás para a
    // frente para a gaveta ficar na ordem certa: resumo em cima e, embaixo
    // dele, do mais antigo para o mais recente.
    for (const aviso of [...avisos].reverse()) {
      try {
        await webpush.sendNotification(
          { endpoint: i.endpoint, keys: { p256dh: i.p256dh, auth: i.auth } },
          JSON.stringify(aviso),
          { TTL: 60 * 60 * 6 }
        );
        enviados++;
      } catch (e: any) {
        // 404/410: o navegador não reconhece mais este aparelho (desinstalou, limpou dados).
        if (e?.statusCode === 404 || e?.statusCode === 410) {
          await admin.from("push_inscricoes").delete().eq("id", i.id);
          removidos++;
          morto = true;
          break;
        }
        falhas.push(String(e?.statusCode ?? e?.message ?? e));
      }
    }
    if (!morto) await admin.from("push_inscricoes").update({ ultimo_envio: new Date().toISOString() }).eq("id", i.id);
  }
  return json({ tipo, enviados, removidos, falhas, aparelhos: (inscricoes ?? []).length, avisos: avisos.map((a) => a.title) });
});
