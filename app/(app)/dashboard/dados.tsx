import Link from "next/link";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { createClient } from "@/lib/supabase/server";
import { resolvePeriod, resolverPeriodo, hojeLocal, somarDias, primeiroDiaDoMes, ultimoDiaDoMes } from "@/lib/period";
import { formatCurrency } from "@/lib/format";
import { fetchSettings } from "@/lib/settings";
import { buscarPendencias, buscarTaxasAReceber, buscarReservasSemDisparos } from "@/lib/pendencias";
import PeriodFilter from "@/components/PeriodFilter";
import DashboardCharts from "@/components/DashboardCharts";
import OpportunityRadar from "@/components/OpportunityRadar";
import MesCard from "@/components/dashboard/MesCard";
import PrecisaDeVoce, { type AvisoDash } from "@/components/dashboard/PrecisaDeVoce";
import PrevisaoCaixaCard from "@/components/PrevisaoCaixaCard";
import { preverCaixa, type ReservaFutura, type LocacaoPassada } from "@/lib/previsao";
import { calcularMetaDoMes } from "@/lib/meta-mes";
import { ehForaDoResultado } from "@/lib/ajuste-saldo";
import AjustarSaldoLink from "@/components/AjustarSaldoLink";
import { foraDoResultadoPorCartao, foraDoSaldo } from "@/lib/cartao";
import { buscarTodas } from "@/lib/buscar-todas";
import { diasDoPeriodo } from "@/lib/period";
import { DIAS_AVISO_VENCIMENTO, descontosVencendo } from "@/lib/indicacao";
import { situacaoAplicador } from "@/lib/aplicador";
import { situacaoRevisao } from "@/lib/revisao";
import { aguaPrecisaTrocar, situacaoAgua, textoAvisoAgua, ultimaTrocaPorEquipamento } from "@/lib/manutencao-equipamento";
import { LinkCliente } from "@/components/Atalhos";
import { linkDiaAgenda, linkEvento } from "@/lib/atalhos";
import { CalendarDays, HandCoins, Wallet } from "lucide-react";
import { IconeChip } from "@/components/ui/Visual";
import { carregarRelacionamento } from "@/lib/carregar-relacionamento";
import { carregarDiasLivresDoMes, carregarEncaixe } from "@/lib/carregar-encaixe";
import { montarPlanoMeta } from "@/lib/plano-meta";
import PlanoDaMeta from "@/components/dashboard/PlanoDaMeta";
import { filtrarAvisosOcultos } from "@/lib/avisos-dashboard";
import { carregarLembretesFatura } from "@/lib/carregar-lembrete-fatura";
import { carregarPrazos, type PrazoComCliente } from "@/lib/carregar-prazos";
import { carregarFilaDatas, type DataNaFila } from "@/lib/carregar-fila-datas";
import { carregarAcompanhamento, type ItemAcompanhamento } from "@/lib/carregar-acompanhamento";
import { alertasDaFila, DIAS_CHEGANDO } from "@/lib/lista-espera";
import { dataAtendivel } from "@/lib/pedidos-data";
import { textoHoras } from "@/lib/fila-datas";
import { diaMes, linkImportarFatura, type LembreteFatura } from "@/lib/lembrete-fatura";

function formatWeekdayDate(dateStr: string) {
  const d = new Date(`${dateStr}T00:00:00`);
  const s = format(d, "EEE, dd 'de' MMM", { locale: ptBR });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Todos os dados do Dashboard, inclusive os avisos do "Precisa de você".
 * A tela de Avisos (/avisos) e a contagem do sino (/api/pendencias) usam a
 * mesma função, para o número nunca divergir do Dashboard.
 */
export async function carregarDashboard(recebidos: { period?: string; from?: string; to?: string }) {
  // O Dashboard abre no mês (pedido do dono, 17/10/2026); "Hoje" fica no filtro.
  const searchParams = { ...recebidos, period: recebidos.period ?? (recebidos.from ? "personalizado" : "mes") };
  const supabase = createClient();
  const { from, to } = resolvePeriod(searchParams.period, searchParams.from, searchParams.to);
  const fromStr = from.toISOString().slice(0, 10);
  const toStr = to.toISOString().slice(0, 10);
  const todayStr = hojeLocal();
  // Âncora ao meio-dia UTC do "hoje" de Brasília: somar dias daqui nunca
  // escorrega de dia (Date.now() em UTC errava depois das 21h).
  const hojeAncora = new Date(`${todayStr}T12:00:00Z`).getTime();
  const somaDias = (n: number) => new Date(hojeAncora + n * 86400000);

  // O Dashboard é tela de decisão, então registro de teste não entra em
  // nenhum número. Onde a consulta lê de uma view _contabilizaveis, esse
  // filtro já vem de dentro dela junto com a exclusão de locação
  // cancelada, e por isso o .eq("is_test", false) não aparece; onde lê a
  // tabela crua, o filtro continua explícito na consulta.
  // Lançamentos do período filtrado, para os gráficos (resultado, fluxo e categorias).
  // Em páginas (o Supabase devolve no máximo 1000 linhas) e com erro visível: soma pela
  // metade seria pior que a tela de erro.
  const transactions = await buscarTodas((de, ate) =>
    supabase
      .from("transactions_contabilizaveis")
      .select("id, type, amount, date, category_id, cartao_mov, categories(name)")
      .eq("scope", "harmonize")
      .gte("date", fromStr)
      .lte("date", toStr)
      .order("id")
      .range(de, ate)
  );

  // Todos os lançamentos históricos, para o Saldo acumulado (não depende do filtro de período)
  const allTimeTransactions = await buscarTodas((de, ate) =>
    supabase
      .from("transactions_contabilizaveis")
      .select("type, amount, cartao_mov, payment_method")
      .eq("scope", "harmonize")
      .order("id")
      .range(de, ate)
  );

  // Contagem de locações do período, sem cancelada nem teste (as canceladas
  // têm card próprio). Serve ao card "Locações" e de divisor do ticket médio.
  const { count: billableRentalsCount } = await supabase
    .from("rentals_contabilizaveis")
    .select("id", { count: "exact", head: true })
    .gte("event_date", fromStr)
    .lte("event_date", toStr);

  // Concluídas: evento no passado (antes de hoje) e não cancelado — não
  // depende do status estar manualmente marcado como "realizada", porque
  // na prática esse campo raramente é atualizado depois que a data passa.
  // Reagendadas: soma rentals.rescheduled (locações já formalizadas) com
  // calendar_events.rescheduled de reservas que ainda não viraram rental
  // (rental_id nulo) — a mesma lacuna corrigida no modal do Funil.
  // Conta pela data em que o reagendamento ACONTECEU (rescheduled_at),
  // não pela data para onde o evento foi. rescheduled_at tem hora, então
  // o recorte cobre o dia inteiro no fuso de Brasília: comparar com
  // `to` direto (meia-noite UTC) deixava de fora quase todo o último dia
  // do período, e um período de um dia só ("hoje") contava zero.
  const reagendadoDesde = `${fromStr}T00:00:00-03:00`;
  const reagendadoAte = `${toStr}T23:59:59.999-03:00`;
  const [{ count: concluidasCount }, { count: canceladasCount }, rescheduledRentalsRes, rescheduledEventsRes] =
    await Promise.all([
      supabase
        .from("rentals")
        .select("id", { count: "exact", head: true })
        .neq("status", "cancelada")
        .eq("is_test", false)
        .lt("event_date", todayStr)
        .gte("event_date", fromStr)
        .lte("event_date", toStr),
      supabase
        .from("rentals")
        .select("id", { count: "exact", head: true })
        .eq("status", "cancelada")
        .eq("is_test", false)
        .gte("event_date", fromStr)
        .lte("event_date", toStr),
      supabase
        .from("rentals")
        .select("id", { count: "exact", head: true })
        .eq("rescheduled", true)
        .eq("is_test", false)
        .gte("rescheduled_at", reagendadoDesde)
        .lte("rescheduled_at", reagendadoAte),
      supabase
        .from("calendar_events")
        .select("id", { count: "exact", head: true })
        .eq("rescheduled", true)
        .eq("is_test", false)
        .is("rental_id", null)
        .gte("rescheduled_at", reagendadoDesde)
        .lte("rescheduled_at", reagendadoAte),
    ]);

  const reagendadasCount = (rescheduledRentalsRes.count ?? 0) + (rescheduledEventsRes.count ?? 0);

  // Resumo por equipamento (HIPRO 1 / HIPRO 2), no mesmo período filtrado
  // acima — antes só existia na tela separada de Equipamentos; junto no
  // Dashboard porque é a primeira coisa que se quer ver ao abrir o app.
  const { data: equipments } = await supabase.from("equipments").select("id, code, name").order("code");
  // Receita por equipamento sai da view: os contadores acima ficam na
  // tabela rentals de propósito, porque contar cancelada é justamente o
  // objetivo de um deles, mas somar dinheiro de cancelada não é.
  const { data: equipmentRentals } = await supabase
    .from("rentals_contabilizaveis")
    .select("id, equipment_id, calculated_value")
    .gte("event_date", fromStr)
    .lte("event_date", toStr);

  // Saldo em aberto por locação, para calcular o pendente de cada
  // equipamento sem precisar duplicar a lógica de pagamento parcial que já
  // vive na view rentals_situacao_pagamento.
  const rentalIds = (equipmentRentals ?? []).map((r) => r.id);
  const { data: situacoes } = rentalIds.length
    ? await supabase
        .from("rentals_situacao_pagamento")
        .select("rental_id, saldo")
        .in("rental_id", rentalIds)
    : { data: [] as { rental_id: string; saldo: number }[] };

  const saldoByRentalId = new Map((situacoes ?? []).map((s) => [s.rental_id, Number(s.saldo)]));

  // Ocupação por equipamento: dias com agendamento (locação ou pré-reserva
  // não cancelada) sobre dias disponíveis. Disponível = segunda a sábado,
  // a mesma regra do radar (domingo não é dia útil), mais os domingos que
  // tiveram agendamento, para a conta nunca passar de 100%. Com o filtro
  // em um dia só ("hoje"), um percentual de um dia não diz nada, então o
  // recorte vira o mês corrente.
  // Meta do mês: sempre o mês corrente, independente do filtro de período.
  const mesInicio = primeiroDiaDoMes(todayStr);
  const mesFim = ultimoDiaDoMes(todayStr);
  const [{ count: locacoesMesCount }, { count: preReservasMesCount }] = await Promise.all([
    supabase
      .from("rentals_contabilizaveis")
      .select("id", { count: "exact", head: true })
      .gte("event_date", mesInicio)
      .lte("event_date", mesFim),
    supabase
      .from("calendar_events")
      .select("id", { count: "exact", head: true })
      .eq("is_test", false)
      .eq("status", "pre_reserva")
      .is("rental_id", null)
      .gte("date_start", mesInicio)
      .lte("date_start", mesFim),
  ]);
  const locMes = locacoesMesCount ?? 0;
  const preMes = preReservasMesCount ?? 0;
  const { data: valoresMes } = await supabase
    .from("rentals_contabilizaveis")
    .select("calculated_value")
    .gte("event_date", mesInicio)
    .lte("event_date", mesFim);
  const faturamentoMes = (valoresMes ?? []).reduce((soma, r: any) => soma + Number(r.calculated_value ?? 0), 0);

  // Reservas de HIPRO com a taxa ainda pendente e data por vir; as que
  // passaram do prazo de cobrança (settings.dias_cobranca_taxa) ficam em
  // destaque. Só aviso, sempre sobre o presente, independente do filtro de
  // período. A baixa é feita em Pendências, no mesmo lugar do aviso.
  const { diasCobrancaTaxa, despesasFixas: todasFixas, preferencias } = await fetchSettings(supabase);
  // Contas fixas pessoais ficam no Financeiro pessoal; aqui só as do negócio.
  const despesasFixas = todasFixas.filter((f) => f.tipo === "negocio");

  // Quadro "Este mês": sobra (lucro) das locações do mês contra as contas
  // fixas de Configurações. Só locações que contam como faturamento
  // (rentals_contabilizaveis); o lucro de cada uma vem de rentals_lucro.
  // A média por locação usa os últimos dias da base (Configurações, padrão 90), para estimar quantas faltam.
  let metaDoMes = null as ReturnType<typeof calcularMetaDoMes> | null;
  if (despesasFixas.length > 0) {
    const inicioBaseLucro = somarDias(todayStr, -preferencias.metas.baseLucroDias);
    const [{ data: contabilizaveis }, { count: reservasRestantes }] = await Promise.all([
      supabase
        .from("rentals_contabilizaveis")
        .select("id, event_date")
        .gte("event_date", inicioBaseLucro < mesInicio ? inicioBaseLucro : mesInicio)
        .lte("event_date", mesFim),
      supabase
        .from("calendar_events")
        .select("id", { count: "exact", head: true })
        .eq("is_test", false)
        .neq("status", "cancelada")
        .is("rental_id", null)
        .in("event_type", ["hipro_1", "hipro_2"])
        .gte("date_start", todayStr)
        .lte("date_start", mesFim),
    ]);
    const ids = (contabilizaveis ?? []).map((r: any) => r.id as string);
    const lucroPorId = new Map<string, number>();
    for (let i = 0; i < ids.length; i += 100) {
      const { data: lucros } = await supabase
        .from("rentals_lucro")
        .select("rental_id, lucro_liquido")
        .in("rental_id", ids.slice(i, i + 100));
      for (const l of lucros ?? []) lucroPorId.set(l.rental_id, Number(l.lucro_liquido));
    }
    let sobraDoMes = 0;
    let locacoesDoMes = 0;
    let somaRecentes = 0;
    let qtdRecentes = 0;
    for (const r of contabilizaveis ?? []) {
      const lucro = lucroPorId.get(r.id) ?? 0;
      if (r.event_date >= mesInicio && r.event_date <= mesFim) {
        sobraDoMes += lucro;
        locacoesDoMes += 1;
      }
      if (r.event_date >= inicioBaseLucro && r.event_date <= todayStr) {
        somaRecentes += lucro;
        qtdRecentes += 1;
      }
    }
    metaDoMes = calcularMetaDoMes({
      despesas: despesasFixas,
      sobraDoMes,
      locacoesDoMes,
      sobraMediaPorLocacao: qtdRecentes > 0 ? somaRecentes / qtdRecentes : null,
      reservasRestantes: reservasRestantes ?? 0,
    });
  }
  const rotuloMesAtual = new Date(`${todayStr}T12:00:00Z`).toLocaleDateString("pt-BR", { month: "long", timeZone: "UTC" });
  const taxasAReceber = await buscarTaxasAReceber(supabase, todayStr, diasCobrancaTaxa);
  const taxasAReceberCount = taxasAReceber.length;
  const taxasVencidasCount = taxasAReceber.filter((t) => t.vencida).length;
  const taxasAReceberTotal = taxasAReceber.reduce((s, t) => s + t.valor, 0);

  // Quem está devendo: total geral de hoje, independente do filtro de
  // período (dívida é estado atual, não movimento do período). Mesma conta
  // da tela de Pendências.
  const pendencias = await buscarPendencias(supabase, todayStr);

  // Previsão de caixa (30 e 60 dias): reservas marcadas, estimadas pela média
  // das locações passadas, mais o que está vencido, menos custos e contas fixas.
  const fim60 = somarDias(todayStr, 60);
  const [{ data: reservasFuturasRaw }, { data: lucrosRaw }, { data: mentoriasRaw }] = await Promise.all([
    supabase
      .from("calendar_events")
      .select("id, date_start, client_id, event_type, is_mentoria, taxa_status, taxa_valor, clients(name)")
      .eq("is_test", false)
      .neq("status", "cancelada")
      .is("rental_id", null)
      .in("event_type", ["hipro_1", "hipro_2", "mentoria"])
      .gte("date_start", todayStr)
      .lte("date_start", fim60),
    supabase.from("rentals_lucro").select("rental_id, client_id, calculated_value, total_despesas"),
    supabase.from("calendar_events").select("rental_id").eq("is_mentoria", true).not("rental_id", "is", null),
  ]);
  const idsMentoria = new Set((mentoriasRaw ?? []).map((m: any) => m.rental_id as string));
  const historicoCaixa: LocacaoPassada[] = (lucrosRaw ?? []).map((l: any) => ({
    clienteId: l.client_id,
    valor: Number(l.calculated_value ?? 0),
    despesas: Number(l.total_despesas ?? 0),
    mentoria: idsMentoria.has(l.rental_id),
  }));
  const reservasFuturas: ReservaFutura[] = (reservasFuturasRaw ?? []).map((e: any) => ({
    id: e.id,
    data: e.date_start,
    clienteId: e.client_id,
    clienteNome: (Array.isArray(e.clients) ? e.clients[0]?.name : e.clients?.name) ?? null,
    equipamento: e.event_type === "hipro_1" ? "HIPRO 1" : e.event_type === "hipro_2" ? "HIPRO 2" : "Mentoria",
    mentoria: !!e.is_mentoria || e.event_type === "mentoria",
    taxaPaga: e.taxa_status === "paga" ? Number(e.taxa_valor ?? 0) : 0,
  }));
  const fixasMensais = despesasFixas.reduce((s, f) => s + (f.valor > 0 ? f.valor : 0), 0);
  // Faturas de cartão da Harmonize ainda não pagas (vencidas também contam).
  const { data: faturasRaw, error: erroFaturas } = await supabase
    .from("faturas_cartao")
    .select("vencimento, total_compras, total_pago")
    .eq("scope", "harmonize")
    .lte("vencimento", fim60);
  // Sem as faturas a previsão sairia maior do que é.
  if (erroFaturas) throw new Error(`Não consegui carregar as faturas do cartão: ${erroFaturas.message}`);
  const faturasAbertas = ((faturasRaw ?? []) as any[])
    .map((f) => ({ vencimento: f.vencimento as string, valor: Math.round((Number(f.total_compras) - Number(f.total_pago)) * 100) / 100 }))
    .filter((f) => f.valor > 0.009);
  const baseCaixa = { hoje: todayStr, reservas: reservasFuturas, historico: historicoCaixa, aReceberVencido: pendencias.total, fixasMensais, faturas: faturasAbertas };
  const previsao30 = preverCaixa({ ...baseCaixa, dias: 30, fim: somarDias(todayStr, 30) });
  const previsao60 = preverCaixa({ ...baseCaixa, dias: 60, fim: fim60 });

  // Reservas que já passaram sem disparos lançados: atendimento feito e
  // ainda não cobrado, invisível em qualquer outra tela.
  const semDisparos = await buscarReservasSemDisparos(supabase, todayStr);

  // Aplicadores com a garantia acabando (90% a 100%). Quem já passou da
  // garantia não avisa: continua funcionando e o aviso ficaria para sempre.
  // Se a view ainda não existir, nada aparece.
  const { data: aplicadoresUso } = await supabase
    .from("aplicadores_uso")
    .select("nome, disparos, garantia_disparos")
    .eq("ativo", true)
    .not("garantia_disparos", "is", null);
  const aplicadoresAlerta = (aplicadoresUso ?? [])
    .map((a) => ({ nome: a.nome as string, ...situacaoAplicador({ disparos: Number(a.disparos), garantia_disparos: Number(a.garantia_disparos) }) }))
    .filter((a) => a.situacao === "perto");

  // Fatura do cartão da Harmonize fechada e ainda não importada (só cartão que já
  // usa importação). É lembrete: se a carga falhar, o aviso só não aparece.
  const faturasParaImportar: LembreteFatura[] = await carregarLembretesFatura(supabase as any, todayStr)
    .then((l) => l.filter((x) => x.scope === "harmonize"))
    .catch(() => []);

  // Revisão anual dos HIPROs: avisa 30 dias antes e quando venceu. Consulta
  // à parte para não derrubar nada se a coluna ainda não existir.
  const { data: revisoesRaw } = await supabase.from("equipments").select("code, name, ultima_revisao");
  const revisoesAlerta = (revisoesRaw ?? [])
    .map((e) => ({ code: e.code as string, nome: e.name as string, ...situacaoRevisao(e.ultima_revisao as string | null, todayStr) }))
    .filter((e) => e.situacao === "perto" || e.situacao === "vencida");

  // Troca de água dos HIPROs (a cada 15 dias): avisa quando vence hoje ou está
  // atrasada. Sem nenhuma troca registrada, pede uma vez para registrar a
  // última. Se a tabela ainda não existir (SQL não rodado), nada aparece.
  const { data: trocasAgua, error: erroTrocasAgua } = await supabase
    .from("manutencoes_equipamento")
    .select("equipment_id, tipo, feita_em")
    .eq("tipo", "troca_agua")
    .order("feita_em", { ascending: false })
    .limit(200);
  const ultimaAgua = ultimaTrocaPorEquipamento((trocasAgua ?? []) as { equipment_id: string; tipo: string; feita_em: string }[]);
  const { data: equipamentosAgua } = erroTrocasAgua
    ? { data: [] as { id: string; code: string; name: string }[] }
    : await supabase.from("equipments").select("id, code, name").order("code");
  const aguaEquipamentos = (equipamentosAgua ?? []).map((e) => ({
    code: e.code as string,
    nome: e.name as string,
    ...situacaoAgua(ultimaAgua.get(e.id as string) ?? null, todayStr),
  }));
  const aguaAlerta = aguaEquipamentos.filter(aguaPrecisaTrocar);
  const aguaNuncaRegistrada = aguaEquipamentos.length > 0 && aguaEquipamentos.every((e) => e.situacao === "nunca");

  const umDiaSo = fromStr === toStr;
  const ocupInicio = umDiaSo ? primeiroDiaDoMes(todayStr) : fromStr;
  const ocupFim = umDiaSo ? ultimoDiaDoMes(todayStr) : toStr;
  const { data: eventosOcupacao } = await supabase
    .from("calendar_events")
    .select("equipment_id, date_start, date_end")
    .eq("is_test", false)
    .neq("status", "cancelada")
    .not("equipment_id", "is", null)
    .lte("date_start", ocupFim)
    .gte("date_end", ocupInicio);

  const diasDoRecorte: string[] = [];
  for (let d = ocupInicio; d <= ocupFim && diasDoRecorte.length < 400; d = somarDias(d, 1)) diasDoRecorte.push(d);
  const ehDomingo = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay() === 0;

  const ocupadosPorEquip = new Map<string, Set<string>>();
  for (const ev of eventosOcupacao ?? []) {
    const set = ocupadosPorEquip.get(ev.equipment_id as string) ?? new Set<string>();
    const ini = (ev.date_start as string) < ocupInicio ? ocupInicio : (ev.date_start as string);
    const fim = (ev.date_end as string) > ocupFim ? ocupFim : (ev.date_end as string);
    for (let d = ini; d <= fim && set.size < 400; d = somarDias(d, 1)) set.add(d);
    ocupadosPorEquip.set(ev.equipment_id as string, set);
  }
  const ocupacaoDe = (equipmentId: string) => {
    const ocupados = ocupadosPorEquip.get(equipmentId) ?? new Set<string>();
    const disponiveis = diasDoRecorte.filter((d) => !ehDomingo(d) || ocupados.has(d)).length;
    return { ocupados: ocupados.size, disponiveis, pct: disponiveis > 0 ? ocupados.size / disponiveis : 0 };
  };
  const rotuloOcupacao = umDiaSo
    ? "no mês corrente"
    : `de ${ocupInicio.split("-").reverse().join("/")} a ${ocupFim.split("-").reverse().join("/")}`;

  // Tarefas: o Dashboard é a tela que se abre todo dia, então é aqui que elas
  // precisam nascer e aparecer (antes só nasciam ao abrir Funil ou Tarefas, e
  // a tarefa pós-locação some se passar a janela sem ninguém abrir essas
  // telas). Falha aqui não derruba o Dashboard: é aviso, não dinheiro.
  await supabase.rpc("gerar_tarefas_recontato");
  await supabase.rpc("gerar_tarefas_agenda");
  const { data: tarefasPendentes } = await supabase
    .from("tasks")
    .select("id, type, due_date")
    .eq("status", "pendente")
    .eq("is_test", false);
  const tarefasDeHoje = (tarefasPendentes ?? []).filter((t: any) => t.due_date <= todayStr);
  const tarefasPorTipo = new Map<string, number>();
  for (const t of tarefasDeHoje as any[]) tarefasPorTipo.set(t.type, (tarefasPorTipo.get(t.type) ?? 0) + 1);
  const ROTULO_TAREFA: Record<string, string> = {
    recontato: "recontato",
    pos_locacao: "pós-locação",
    contato_inicial: "contato inicial",
    cobranca_taxa: "cobrança de taxa",
    confirmacao: "confirmação",
    followup: "follow-up",
  };
  const resumoTarefas = Array.from(tarefasPorTipo.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([tipo, qtd]) => `${qtd} ${ROTULO_TAREFA[tipo] ?? tipo}`)
    .join(", ");

  // Respostas do formulário da Academy esperando revisão.
  const { count: cadastrosNovos } = await supabase
    .from("cadastros_recebidos")
    .select("id", { count: "exact", head: true })
    .eq("status", "pendente");

  // Programa de indicação: nome de quem indicou que não bateu com um cadastro só
  // (sem o SQL, a coluna não existe e o aviso não aparece).
  const { count: indicacoesParaLigar } = await supabase
    .from("clients")
    .select("id", { count: "exact", head: true })
    .not("indicacao_nome", "is", null)
    .is("indicado_por", null)
    .eq("is_test", false);

  // Pedidos de data do portal ainda sem resposta (sem o SQL, a tabela não existe e nada aparece).
  const { data: pedidosAbertos } = await supabase
    .from("pedidos_data")
    .select("created_at, clients(name, display_name)")
    .eq("status", "aberto")
    .order("created_at", { ascending: true })
    .limit(20);

  // Notas fiscais pedidas ao financeiro que ainda não chegaram (14/12/2026; sem o SQL, nada aparece).
  const { data: notasPedidas } = await supabase.from("notas_fiscais").select("pedida_em").eq("status", "pedida").limit(200);
  const notasAtrasadas = (notasPedidas ?? []).filter(
    (n: { pedida_em: string | null }) => n.pedida_em && Date.now() - new Date(n.pedida_em).getTime() >= 3 * 86400000
  ).length;

  // Prazo de 24 horas para decidir a data acabando ou vencido sem pagamento (06/12/2026).
  // Falha aqui não derruba o Dashboard: só não mostra o aviso.
  let prazosAcabando: PrazoComCliente[] = [];
  try {
    prazosAcabando = await carregarPrazos(supabase, todayStr);
  } catch {
    prazosAcabando = [];
  }
  // Lista de espera (08/12/2026): pedido anotado sem a cliente avisada e data com outra pessoa querendo.
  let filaDatas: DataNaFila[] = [];
  let filaPassadas: DataNaFila[] = [];
  try {
    ({ datas: filaDatas, passadas: filaPassadas } = await carregarFilaDatas(supabase, todayStr));
  } catch {
    filaDatas = [];
    filaPassadas = [];
  }

  // Clientes novas na vez da mensagem de 30, 60 ou 90 dias (18/12/2026).
  let acompanhamentos: ItemAcompanhamento[] = [];
  try {
    acompanhamentos = await carregarAcompanhamento(supabase, todayStr);
  } catch {
    acompanhamentos = [];
  }

  // Taxa de reserva que a cliente disse ter pago pelo portal, esperando o dono conferir.
  const { data: taxasAvisadas } = await supabase
    .from("calendar_events")
    .select("id, date_start, clients(name, display_name)")
    .eq("taxa_status", "pendente")
    .neq("status", "cancelada")
    .eq("is_test", false)
    .not("taxa_comprovante_em", "is", null)
    .order("date_start")
    .limit(20);

  // Descontos de indicação que vencem em até 3 dias (sem o SQL, a tabela não existe e nada aparece).
  const { data: descontosPerto } = await supabase
    .from("descontos_indicacao")
    .select("valido_ate, usado_em")
    .is("usado_em", null)
    .gte("valido_ate", hojeLocal())
    .lte("valido_ate", somarDias(hojeLocal(), DIAS_AVISO_VENCIMENTO));
  const descontosVencendoLista = descontosVencendo((descontosPerto ?? []) as { valido_ate: string; usado_em: string | null }[], hojeLocal());

  // Sugestões da IA do WhatsApp esperando o dono (sem o SQL da etapa 2, a tabela não existe e nada aparece).
  const { data: sugestoesIa } = await supabase.from("wa_ia_acoes").select("tipo").eq("status", "sugerida").limit(200);

  // Cadastros sem cidade (ficam fora do Encaixe e das Melhores datas).
  const { count: semCidadeCount } = await supabase
    .from("clients")
    .select("id", { count: "exact", head: true })
    .eq("is_test", false)
    .neq("stage", "desqualificado")
    .or("city.is.null,city.eq.");

  // Clientes que preencheram o formulário do Planejador e ainda esperam o acesso.
  const { data: convitesPreenchidos } = await supabase
    .from("convites_cadastro")
    .select("id, resultado_client_id, preenchido_em, clients:resultado_client_id(name, display_name, treatment)")
    .not("preenchido_em", "is", null)
    .not("resultado_client_id", "is", null)
    .order("preenchido_em", { ascending: false })
    .limit(20);
  const idsConvite = Array.from(new Set((convitesPreenchidos ?? []).map((c: any) => c.resultado_client_id)));
  const { data: loginsAtivos } = idsConvite.length
    ? await supabase.from("profiles").select("cliente_id").in("cliente_id", idsConvite).eq("active", true)
    : { data: [] as { cliente_id: string }[] };
  const comLogin = new Set((loginsAtivos ?? []).map((p: any) => p.cliente_id));
  const vistos = new Set<string>();
  const acessosParaLiberar = (convitesPreenchidos ?? [])
    .filter((c: any) => !comLogin.has(c.resultado_client_id) && !vistos.has(c.resultado_client_id) && vistos.add(c.resultado_client_id))
    .map((c: any) => {
      const cl = Array.isArray(c.clients) ? c.clients[0] : c.clients;
      return { clientId: c.resultado_client_id as string, nome: [cl?.treatment, cl?.display_name || cl?.name].filter(Boolean).join(" ") || "Cliente" };
    });

  const in7Str = somaDias(7).toISOString().slice(0, 10);
  const { count: pendingConfirmations } = await supabase
    .from("calendar_events")
    .select("id", { count: "exact", head: true })
    .eq("confirmed", false)
    .eq("is_test", false)
    .neq("status", "cancelada")
    // Compromisso pessoal ("Outro") não é atendimento: não pede confirmação.
    .neq("event_type", "outros")
    .gte("date_start", todayStr)
    .lte("date_start", in7Str);

  // Próximas locações (prévia no Dashboard) — eventos de HIPRO 1/2 a partir
  // de hoje, pra dar um resumo rápido da agenda sem precisar abrir a tela
  // de Agenda. Busca um pouco mais que 7 pra poder agrupar corretamente
  // quando os dois HIPROs caem no mesmo dia.
  const { data: upcomingRaw } = await supabase
    .from("calendar_events")
    .select("id, event_type, date_start, confirmed, client_id, clients(name)")
    .eq("is_test", false)
    .in("event_type", ["hipro_1", "hipro_2"])
    .neq("status", "cancelada")
    .gte("date_start", todayStr)
    .order("date_start", { ascending: true })
    .limit(14);

  const normalizedUpcoming = (upcomingRaw ?? []).map((e: any) => ({
    ...e,
    clients: Array.isArray(e.clients) ? (e.clients[0] ?? null) : (e.clients ?? null),
  }));

  const upcomingByDate = new Map<string, typeof normalizedUpcoming>();
  for (const e of normalizedUpcoming) {
    const list = upcomingByDate.get(e.date_start) ?? [];
    list.push(e);
    upcomingByDate.set(e.date_start, list);
  }
  const upcomingGroups: { date: string; events: typeof normalizedUpcoming }[] = [];
  let countedLocacoes = 0;
  for (const [date, events] of upcomingByDate) {
    if (countedLocacoes >= 7) break;
    upcomingGroups.push({ date, events });
    countedLocacoes += events.length;
  }

  // Radar de oportunidades: cruza dias com os 2 HIPROs livres nos próximos
  // 30 dias com leads que esfriaram (Nutrição/Interesse, sem data travada).
  // Equipamento parado é receita parada, e ninguém para pra somar isso com
  // "quem eu já deveria ter reativado" — o radar faz essa conta sozinho.
  const radarHorizonDays = 30;
  const radarEndStr = somaDias(radarHorizonDays).toISOString().slice(0, 10);
  const { data: radarEvents } = await supabase
    .from("calendar_events")
    .select("date_start, date_end, client_id, clients(city)")
    .eq("is_test", false)
    .in("event_type", ["hipro_1", "hipro_2"])
    .neq("status", "cancelada")
    .gt("date_end", todayStr)
    .lte("date_start", radarEndStr);

  const normalizedRadarEvents = (radarEvents ?? []).map((e: any) => ({
    date_start: e.date_start as string,
    date_end: (e.date_end ?? e.date_start) as string,
    city: (Array.isArray(e.clients) ? e.clients[0]?.city : e.clients?.city) ?? null,
  }));
  const busyDaysSet = new Set(normalizedRadarEvents.flatMap((e) => diasDoPeriodo(e.date_start, e.date_end)));
  const citiesInRoute = Array.from(
    new Set(normalizedRadarEvents.map((e) => e.city).filter((c): c is string => !!c))
  );

  const freeDays: string[] = [];
  for (let i = 1; i <= radarHorizonDays; i++) {
    const dateObj = somaDias(i);
    if (dateObj.getUTCDay() === 0) continue; // domingo nunca entra como dia livre sugerido
    const d = dateObj.toISOString().slice(0, 10);
    if (!busyDaysSet.has(d)) freeDays.push(d);
  }

  const { data: dormantLeads } = await supabase
    .from("clients")
    .select("id, name, city, whatsapp, stage")
    .eq("is_test", false)
    .in("stage", ["nutricao", "qualificado"])
    .order("name");

  // Empréstimo a terceiros, a devolução dele e o ajuste de saldo mexem no caixa
  // (Saldo), mas não são receita nem despesa: ficam fora de Entradas, Saídas, Resultado e gráficos.
  const normalizedRows = (transactions ?? [])
    .map((t: any) => ({
      ...t,
      categories: Array.isArray(t.categories) ? (t.categories[0] ?? null) : (t.categories ?? null),
    }))
    .filter((t: any) => !ehForaDoResultado(t.categories?.name) && !foraDoResultadoPorCartao(t.cartao_mov));
  // Compra no cartão só tira dinheiro quando a fatura é paga.
  const saldoTotal = (allTimeTransactions ?? []).filter((t: any) => !foraDoSaldo(t)).reduce(
    (sum, t) => sum + (t.type === "entrada" ? Number(t.amount) : -Number(t.amount)),
    0
  );

  // Ticket médio = valor das locações do período dividido pelo número de
  // locações contabilizáveis (sem cancelada nem teste). Antes dividia todas
  // as entradas de caixa (taxa de reserva, mentoria, ajuda de custo,
  // recebimento de locações de outros períodos), o que inflava o número.
  const valorLocacoesPeriodo = (equipmentRentals ?? []).reduce((sum, r) => sum + Number(r.calculated_value), 0);
  const ticketMedio = billableRentalsCount && billableRentalsCount > 0 ? valorLocacoesPeriodo / billableRentalsCount : 0;

  const EQUIPMENT_COLORS: Record<string, string> = {
    hipro_1: "bg-brand-teal",
    hipro_2: "bg-brand-blue",
  };
  const equipmentSummary = (equipments ?? []).map((eq) => {
    const eqRentals = (equipmentRentals ?? []).filter((r) => r.equipment_id === eq.id);
    return {
      ...eq,
      locacoes: eqRentals.length,
      receita: eqRentals.reduce((sum, r) => sum + Number(r.calculated_value), 0),
      pendente: eqRentals.reduce((sum, r) => sum + (saldoByRentalId.get(r.id) ?? 0), 0),
      ocupacao: ocupacaoDe(eq.id),
    };
  });

  // Query string do período atual, repassada para a página de detalhe do
  // equipamento, para que ela mantenha o mesmo filtro de datas do Dashboard.
  const ocupacaoGeral = equipmentSummary.reduce(
    (acc, eq) => ({ ocupados: acc.ocupados + eq.ocupacao.ocupados, disponiveis: acc.disponiveis + eq.ocupacao.disponiveis }),
    { ocupados: 0, disponiveis: 0 }
  );
  const ocupacaoGeralPct = ocupacaoGeral.disponiveis > 0 ? ocupacaoGeral.ocupados / ocupacaoGeral.disponiveis : 0;

  const periodQuery = new URLSearchParams({ from: fromStr, to: toStr }).toString();

  // Saudação do topo.
  const { data: { user: usuario } } = await supabase.auth.getUser();
  const { data: perfilDash } = usuario
    ? await supabase.from("profiles").select("name").eq("id", usuario.id).single()
    : { data: null };
  const nomePerfil = ((perfilDash?.name as string | undefined) ?? "").trim();
  const primeiroNome = nomePerfil.includes("@") ? "" : (nomePerfil.split(/\s+/)[0] ?? "");
  const hora = Number(new Intl.DateTimeFormat("pt-BR", { hour: "numeric", hour12: false, timeZone: "America/Sao_Paulo" }).format(new Date()));
  const saudacao = hora < 12 ? "Bom dia" : hora < 18 ? "Boa tarde" : "Boa noite";
  const dataHojeExtenso = format(new Date(`${todayStr}T12:00:00`), "EEE, d 'de' MMM", { locale: ptBR });
  const tarefasAtrasadas = tarefasDeHoje.filter((t: any) => t.due_date < todayStr).length;

  // Todos os avisos num bloco só, cada um levando à lista do que avisa.
  const avisos: AvisoDash[] = [];
  if (taxasAReceberCount > 0)
    avisos.push({
      id: "taxas",
      icone: "taxa",
      texto: `${taxasAReceberCount} ${taxasAReceberCount === 1 ? "taxa de reserva" : "taxas de reserva"} a receber`,
      detalhe: `${formatCurrency(taxasAReceberTotal)}${taxasVencidasCount > 0 ? ` · ${taxasVencidasCount} ${taxasVencidasCount === 1 ? "vencida" : "vencidas"} (mais de ${diasCobrancaTaxa} dias)` : ""}`,
      href: "/pendencias#taxas",
      nivel: taxasVencidasCount > 0 ? "urgente" : "atencao",
    });
  if (semDisparos.length > 0)
    avisos.push({
      id: "sem-disparos",
      icone: "disparos",
      texto: `${semDisparos.length} ${semDisparos.length === 1 ? "atendimento sem disparos lançados" : "atendimentos sem disparos lançados"}`,
      detalhe: "Já passaram e ainda não foram cobrados",
      href: "/pendencias#sem-disparos",
      nivel: "urgente",
    });
  if (revisoesAlerta.length > 0)
    avisos.push({
      id: "revisao",
      icone: "equipamento",
      texto: "Revisão anual dos HIPROs",
      detalhe: revisoesAlerta
        .map((e) => (e.situacao === "vencida" ? `${e.nome} vencida` : e.dias === 0 ? `${e.nome} hoje` : `${e.nome} em ${e.dias} ${e.dias === 1 ? "dia" : "dias"}`))
        .join(", "),
      href: `/equipamentos#revisao-${revisoesAlerta[0].code}`,
      nivel: revisoesAlerta.some((e) => e.situacao === "vencida") ? "urgente" : "atencao",
    });
  if (aguaAlerta.length > 0)
    avisos.push({
      id: "agua",
      icone: "agua",
      texto: "Trocar a água do HIPRO",
      detalhe: aguaAlerta.map((e) => textoAvisoAgua(e.nome, e)).join(", "),
      href: `/equipamentos#agua-${aguaAlerta[0].code}`,
      nivel: aguaAlerta.some((e) => e.situacao === "atrasada") ? "urgente" : "atencao",
    });
  else if (aguaNuncaRegistrada)
    avisos.push({
      id: "agua",
      icone: "agua",
      texto: "Registre a última troca de água dos HIPROs",
      detalhe: "A troca é a cada 15 dias; com o registro, o app avisa quando vencer",
      href: `/equipamentos#agua-${aguaEquipamentos[0].code}`,
      nivel: "info",
    });
  if (pendingConfirmations && pendingConfirmations > 0)
    avisos.push({
      id: "confirmacoes",
      icone: "confirmacao",
      texto: `${pendingConfirmations} ${pendingConfirmations === 1 ? "atendimento sem confirmação" : "atendimentos sem confirmação"}`,
      detalhe: "Nos próximos 7 dias",
      href: "/agenda#confirmacoes",
      nivel: "atencao",
    });
  if (tarefasDeHoje.length > 0)
    avisos.push({
      id: "tarefas",
      icone: "tarefas",
      texto: `Atacar a fila: ${tarefasDeHoje.length} ${tarefasDeHoje.length === 1 ? "tarefa" : "tarefas"}${tarefasAtrasadas > 0 ? ` (${tarefasAtrasadas} atrasada${tarefasAtrasadas > 1 ? "s" : ""})` : ""}`,
      detalhe: resumoTarefas,
      href: "/tarefas?fila=1",
      nivel: tarefasAtrasadas > 0 ? "atencao" : "info",
    });
  // Relacionamento: quem está na hora de uma conversa (no máximo 8 por dia).
  let paraChamar = 0;
  let encaixes: Awaited<ReturnType<typeof carregarEncaixe>> = [];
  try {
    const carteira = await carregarRelacionamento(supabase, todayStr, preferencias.relacionamento);
    paraChamar = carteira.filter((p) => p.devida).length;
    // Encaixe: datas livres coladas a um atendimento, com gente por perto.
    encaixes = await carregarEncaixe(supabase, todayStr, { pessoas: carteira, encaixe: preferencias.encaixe }).catch(() => []);
  } catch {
    // aviso opcional: sem ele o Dashboard segue
  }
  // Plano para a meta: só lê dados que as telas já usam; sem ele o Dashboard segue.
  let planoMeta: ReturnType<typeof montarPlanoMeta> = null;
  try {
    const diasLivres = await carregarDiasLivresDoMes(supabase, todayStr);
    planoMeta = montarPlanoMeta({
      hoje: todayStr,
      metaMin: preferencias.metas.min,
      locacoes: locMes,
      reservadas: preMes,
      diasLivres,
      // Dia com só um HIPRO livre não é dia livre do plano (regra dos dois HIPROs).
      datasComGente: encaixes.filter((o) => !o.hiproLivre).map((o) => ({ data: o.data, pessoas: o.candidatas.length })),
      paraChamar,
    });
  } catch {
    planoMeta = null;
  }
  if (encaixes.length > 0)
    avisos.push({
      id: "encaixe",
      icone: "agenda",
      texto: `${encaixes.length} ${encaixes.length === 1 ? "data livre para encaixar" : "datas livres para encaixar"} perto de onde você vai estar`,
      detalhe: encaixes
        .slice(0, 2)
        .map((o) => {
          const dia = `${o.data.slice(8, 10)}/${o.data.slice(5, 7)}`;
          const pediu = o.candidatas.find((c) => c.pediuData);
          if (pediu) return `${dia}: ${pediu.pessoa.displayName || pediu.pessoa.nome} pediu esta data`;
          return `${dia} perto de ${o.ancoras[0]?.cidade ?? "você"} (${o.candidatas.length})`;
        })
        .join(" · "),
      href: encaixes.length === 1 ? `/agenda/encaixe?data=${encaixes[0].data}` : "/agenda/encaixe",
      nivel: "info",
    });
  if (paraChamar > 0)
    avisos.push({
      id: "relacionamento",
      icone: "conversa",
      texto: `${Math.min(paraChamar, preferencias.relacionamento.limiteDiario)} ${Math.min(paraChamar, preferencias.relacionamento.limiteDiario) === 1 ? "pessoa para chamar hoje" : "pessoas para chamar hoje"}`,
      detalhe: "Clientes e leads na hora de uma conversa, com o WhatsApp pronto",
      href: "/relacionamento",
      nivel: "info",
    });
  if (acompanhamentos.length > 0) {
    const a0 = acompanhamentos[0];
    const nomeA = a0.cliente.display_name || a0.cliente.name;
    avisos.push({
      id: "acompanhamento-novas",
      icone: "conversa",
      texto:
        acompanhamentos.length === 1
          ? `${nomeA} completou ${a0.marco} dias da primeira locação`
          : `${acompanhamentos.length} clientes novas para acompanhar`,
      detalhe: "Perguntar dos resultados e da experiência, com o WhatsApp pronto",
      href: "/relacionamento/acompanhamento",
      nivel: "atencao",
    });
  }
  if (aplicadoresAlerta.length > 0)
    avisos.push({
      id: "aplicadores",
      icone: "equipamento",
      texto: "Garantia de aplicador acabando",
      detalhe: aplicadoresAlerta.map((a) => `${a.nome} em ${Math.round((a.pct ?? 0) * 100)}%`).join(", "),
      href: "/equipamentos#aplicadores",
      nivel: "atencao",
    });
  if (faturasParaImportar.length > 0)
    avisos.push({
      id: "importar-fatura",
      icone: "fatura",
      texto:
        faturasParaImportar.length === 1
          ? `Importar fatura do ${faturasParaImportar[0].nome} (fechou ${diaMes(faturasParaImportar[0].fechamento)})`
          : `Importar fatura de ${faturasParaImportar.length} cartões`,
      detalhe:
        faturasParaImportar.length === 1
          ? "Baixe o arquivo OFX no app do banco e importe"
          : faturasParaImportar.map((f) => `${f.nome} (fechou ${diaMes(f.fechamento)})`).join(", "),
      href: linkImportarFatura(faturasParaImportar[0]),
      nivel: "atencao",
    });
  if (cadastrosNovos && cadastrosNovos > 0)
    avisos.push({
      id: "cadastros",
      icone: "cadastro",
      texto: `${cadastrosNovos} ${cadastrosNovos === 1 ? "cadastro novo do formulário" : "cadastros novos do formulário"}`,
      detalhe: "Conferir e liberar na Academy",
      href: "/clientes/cadastros",
      nivel: "info",
    });
  if (semCidadeCount && semCidadeCount > 0)
    avisos.push({
      id: "sem-cidade",
      icone: "agenda",
      texto: `${semCidadeCount} ${semCidadeCount === 1 ? "cadastro sem cidade" : "cadastros sem cidade"}`,
      detalhe: "Ficam fora do Encaixe e das Melhores datas: completar",
      href: "/clientes/cidades",
      nivel: "info",
    });
  if (indicacoesParaLigar && indicacoesParaLigar > 0)
    avisos.push({
      id: "indicacoes",
      icone: "cadastro",
      texto: `${indicacoesParaLigar} ${indicacoesParaLigar === 1 ? "indicação para ligar" : "indicações para ligar"}`,
      detalhe: "Quem indicou não bateu com um cadastro só",
      href: "/clientes/indicacoes",
      nivel: "info",
    });
  if (taxasAvisadas && taxasAvisadas.length > 0) {
    const n = taxasAvisadas.length;
    const t = taxasAvisadas[0] as { id: string; date_start: string; clients?: unknown };
    const cli = (Array.isArray(t.clients) ? t.clients[0] : t.clients) as { name?: string | null; display_name?: string | null } | null;
    avisos.push({
      id: "taxa-comprovante",
      icone: "taxa",
      texto: n === 1 ? `${cli?.display_name || cli?.name || "Uma cliente"} disse que pagou a taxa` : `${n} clientes disseram que pagaram a taxa`,
      detalhe: "Conferir o comprovante no WhatsApp e confirmar a taxa",
      href: n === 1 ? `/agenda?evento=${t.id}` : "/pendencias",
      nivel: "atencao",
    });
  }
  if (prazosAcabando.length > 0) {
    const n = prazosAcabando.length;
    const p = prazosAcabando[0];
    const nome = p.cliente?.display_name || p.cliente?.name || "Uma cliente";
    avisos.push({
      id: "prazos-datas",
      icone: "agenda",
      texto: n === 1 ? `${nome} ainda não pagou a taxa do dia ${p.data.slice(8, 10)}/${p.data.slice(5, 7)}` : `${n} clientes com prazo da data acabando sem pagar`,
      detalhe: n === 1 ? `Prazo ${textoHoras(p.horas)}: chamar para saber se ela fica com a data` : "Chamar cada uma para saber se fica com a data",
      href: "/agenda/fila#prazos",
      nivel: prazosAcabando.some((x) => x.vencido) ? "urgente" : "atencao",
    });
  }
  const naoAvisadas = filaDatas.flatMap((d) => d.fila.filter((p) => p.naoAvisada).map((p) => ({ ...p, data: d.data })));
  if (naoAvisadas.length > 0) {
    const n = naoAvisadas.length;
    const p = naoAvisadas[0];
    avisos.push({
      id: "interesse-nao-avisada",
      icone: "agenda",
      texto: n === 1 ? `${p.cliente.display_name || p.cliente.name || "Uma cliente"} não foi avisada de que não é reserva` : `${n} pedidos de data sem a cliente avisada`,
      detalhe: "Mandar a mensagem da lista de espera, para ela não achar que já reservou",
      href: "/agenda/fila",
      nivel: "urgente",
    });
  }
  const disputas = filaDatas.filter((d) => d.disputa);
  if (disputas.length > 0) {
    const d = disputas[0];
    const primeira = d.fila.find((p) => p.clientId === d.disputa!.primeira);
    const nome = primeira?.cliente.display_name || primeira?.cliente.name || "quem pediu primeiro";
    avisos.push({
      id: "disputa-datas",
      icone: "agenda",
      texto:
        disputas.length === 1
          ? `Outra pessoa também quer o dia ${d.data.slice(8, 10)}/${d.data.slice(5, 7)}`
          : `${disputas.length} datas com mais de uma pessoa interessada`,
      detalhe: disputas.length === 1 ? `Perguntar a ${nome}, que pediu primeiro, se vai ficar com a data` : "Perguntar a quem pediu primeiro se vai ficar com a data",
      href: "/agenda/fila",
      nivel: disputas.some((x) => x.disputa!.atende) ? "urgente" : "atencao",
    });
  }
  // Etapa 2 da lista de espera (09/12/2026): data pedida que está livre, chegando sem vaga ou que passou sem vaga.
  const alertasFila = alertasDaFila(
    filaDatas.map((d) => ({ data: d.data, atende: dataAtendivel(d.situacao), fila: d.fila })),
    filaPassadas,
    todayStr,
    somarDias(todayStr, DIAS_CHEGANDO)
  );
  const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  const nomeFila = (c: { display_name: string | null; name: string | null }) => c.display_name || c.name || "Uma cliente";
  if (alertasFila.liberadas.length > 0) {
    const n = alertasFila.liberadas.length;
    const l = alertasFila.liberadas[0];
    avisos.push({
      id: "data-liberada",
      icone: "agenda",
      texto: n === 1 ? `Dia ${dm(l.data)} está livre: é a vez de ${nomeFila(l.pessoa.cliente)}` : `${n} datas pedidas estão livres`,
      detalhe: n === 1 ? "Avisar que está livre (24 h para pagar a taxa)" : "Avisar quem é a vez em cada data (24 h para pagar a taxa)",
      href: "/agenda/fila#avisos-fila",
      nivel: "urgente",
    });
  }
  if (alertasFila.chegando.length > 0) {
    const pessoas = alertasFila.chegando.flatMap((d) => d.pessoas);
    const c = alertasFila.chegando[0];
    avisos.push({
      id: "data-chegando-sem-vaga",
      icone: "agenda",
      texto:
        pessoas.length === 1
          ? `${nomeFila(c.pessoas[0].cliente)} espera o dia ${dm(c.data)}, que continua sem vaga`
          : `${pessoas.length} pessoas esperando datas que estão chegando sem vaga`,
      detalhe: "Oferecer outra data antes que ela fique sem atendimento",
      href: "/agenda/fila#avisos-fila",
      nivel: "atencao",
    });
  }
  // Data pedida livre chegando (até DIAS_CHEGANDO dias) e ainda sem reserva:
  // a vez já foi avisada, mas não pagou a taxa (15/12/2026, pedido do dono).
  // Prazo vencido já cai em "prazos-datas"; quem não foi avisada, em "data-liberada".
  const livresChegando = filaDatas.filter((d) => {
    if (!dataAtendivel(d.situacao) || d.data <= todayStr || d.data > somarDias(todayStr, DIAS_CHEGANDO)) return false;
    const vez = d.fila.find((p) => !p.prazoVencido);
    return !!vez && !!vez.ofertaEm;
  });
  if (livresChegando.length > 0) {
    const d0 = livresChegando[0];
    const vez = d0.fila.find((p) => !p.prazoVencido)!;
    avisos.push({
      id: "data-chegando-livre",
      icone: "agenda",
      texto:
        livresChegando.length === 1
          ? `Dia ${dm(d0.data)} chegando e ainda sem reserva`
          : `${livresChegando.length} datas pedidas chegando sem reserva`,
      detalhe:
        livresChegando.length === 1
          ? `${nomeFila(vez.cliente)} foi avisada e não pagou a taxa: confirmar com ela ou passar para a próxima`
          : "Quem foi avisada ainda não pagou a taxa: confirmar ou passar para a próxima",
      href: "/agenda/fila",
      nivel: "atencao",
    });
  }
  if (alertasFila.passaram.length > 0) {
    const pessoas = alertasFila.passaram.flatMap((d) => d.pessoas);
    const p0 = alertasFila.passaram[0];
    avisos.push({
      id: "data-passou-sem-vaga",
      icone: "agenda",
      texto:
        pessoas.length === 1
          ? `O dia ${dm(p0.data)} passou e ${nomeFila(p0.pessoas[0].cliente)} ficou sem vaga`
          : `${pessoas.length} pessoas ficaram sem a data que pediram`,
      detalhe: "Oferecer as próximas datas livres",
      href: "/agenda/fila#avisos-fila",
      nivel: "atencao",
    });
  }
  if (pedidosAbertos && pedidosAbertos.length > 0) {
    const n = pedidosAbertos.length;
    const primeiro = pedidosAbertos[0] as { created_at: string; clients?: unknown };
    const cli = (Array.isArray(primeiro.clients) ? primeiro.clients[0] : primeiro.clients) as { name?: string | null; display_name?: string | null } | null;
    const horas = (Date.now() - new Date(primeiro.created_at).getTime()) / 3600000;
    avisos.push({
      id: "pedidos-data",
      icone: "agenda",
      texto: n === 1 ? `${cli?.display_name || cli?.name || "Uma cliente"} pediu uma data` : `${n} pedidos de data das clientes`,
      detalhe: "Pelo portal: ver se está livre e responder no WhatsApp",
      href: "/agenda/pedidos",
      nivel: horas >= 24 ? "urgente" : "atencao",
    });
  }
  if (notasAtrasadas > 0) {
    avisos.push({
      id: "notas-fiscais",
      icone: "disparos",
      texto: notasAtrasadas === 1 ? "1 nota fiscal pedida há 3 dias ou mais" : `${notasAtrasadas} notas fiscais pedidas há 3 dias ou mais`,
      detalhe: "Cobrar o financeiro ou registrar a nota que chegou",
      href: "/financeiro/notas?aba=pedidas",
      nivel: "atencao",
    });
  }
  if (descontosVencendoLista.length > 0) {
    const n = descontosVencendoLista.length;
    const maisPerto = descontosVencendoLista[0].dias;
    avisos.push({
      id: "descontos-vencendo",
      icone: "cadastro",
      texto: `${n} ${n === 1 ? "desconto de indicação vencendo" : "descontos de indicação vencendo"}`,
      detalhe: maisPerto <= 0 ? "Um vence hoje: chamar no WhatsApp" : maisPerto === 1 ? "Um vence amanhã: chamar no WhatsApp" : "Chamar antes que expire",
      href: "/clientes/indicacoes?aba=descontos",
      nivel: maisPerto <= 1 ? "urgente" : "atencao",
    });
  }
  if (sugestoesIa && sugestoesIa.length > 0) {
    const n = sugestoesIa.length;
    const tipos = (sugestoesIa as { tipo: string }[]).map((x) => x.tipo);
    const comprovantes = tipos.filter((t) => t === "comprovante").length;
    const leads = tipos.filter((t) => t === "lead_novo").length;
    const partes = [
      comprovantes ? `${comprovantes} ${comprovantes === 1 ? "comprovante" : "comprovantes"}` : "",
      leads ? `${leads} ${leads === 1 ? "lead novo" : "leads novos"}` : "",
    ].filter(Boolean);
    avisos.push({
      id: "whatsapp-ia",
      icone: "conversa",
      texto: `${n} ${n === 1 ? "sugestão" : "sugestões"} da IA do WhatsApp`,
      detalhe: partes.length ? `${partes.join(" e ")} para conferir: confirmar ou descartar` : "Confirmar ou descartar o que ela leu nas conversas",
      href: "/conversas/ia?filtro=sugestoes",
      nivel: comprovantes ? "atencao" : "info",
    });
  }
  for (const c of acessosParaLiberar)
    avisos.push({
      id: `acesso-${c.clientId}`,
      icone: "acesso",
      texto: `${c.nome} quer acesso ao Planejador`,
      detalhe: "Preencheu o cadastro: liberar no Planejador e na Academy",
      href: `/clientes/${c.clientId}`,
      nivel: "info",
    });

  // Avisos escondidos em Configurações (urgente e acesso nunca somem).
  const avisosMostrados = filtrarAvisosOcultos(avisos, preferencias.dashboard.avisosOcultos);
  const blocoVisivel = (id: string) => !preferencias.dashboard.blocosOcultos.includes(id);

  // Próximos dias na prévia: hoje e os próximos, até 3 dias com atendimento.
  const proximosDias = upcomingGroups.slice(0, 3);
  const rotuloPeriodo = resolverPeriodo(searchParams.period, searchParams.from, searchParams.to).rotulo;

  return { saudacao, primeiroNome, dataHojeExtenso, rotuloMesAtual, locMes, preMes, preferencias, metaDoMes, faturamentoMes, planoMeta, blocoVisivel, avisosMostrados, saldoTotal, pendencias, previsao30, previsao60, freeDays, citiesInRoute, dormantLeads, proximosDias, todayStr, rotuloPeriodo, periodQuery, billableRentalsCount, ticketMedio, concluidasCount, canceladasCount, reagendadasCount, equipmentSummary, EQUIPMENT_COLORS, rotuloOcupacao, ocupacaoGeralPct, normalizedRows, from, to };
}

export default async function DashboardPage(
  props: {
    searchParams: Promise<{ period?: string; from?: string; to?: string }>;
  }
) {
  const { saudacao, primeiroNome, dataHojeExtenso, rotuloMesAtual, locMes, preMes, preferencias, metaDoMes, faturamentoMes, planoMeta, blocoVisivel, avisosMostrados, saldoTotal, pendencias, previsao30, previsao60, freeDays, citiesInRoute, dormantLeads, proximosDias, todayStr, rotuloPeriodo, periodQuery, billableRentalsCount, ticketMedio, concluidasCount, canceladasCount, reagendadasCount, equipmentSummary, EQUIPMENT_COLORS, rotuloOcupacao, ocupacaoGeralPct, normalizedRows, from, to } = await carregarDashboard(await props.searchParams);

  return (
    <div className="space-y-4">
      <MesCard
        saudacao={`${saudacao}${primeiroNome ? `, ${primeiroNome}` : ""} · ${dataHojeExtenso}`}
        rotuloMes={rotuloMesAtual}
        locacoes={locMes}
        preReservas={preMes}
        metaMin={preferencias.metas.min}
        metaMax={preferencias.metas.max}
        meta={metaDoMes}
        faturamento={faturamentoMes}
      />

      {planoMeta && blocoVisivel("plano-meta") && <PlanoDaMeta plano={planoMeta} />}

      <PrecisaDeVoce avisos={avisosMostrados} visiveis={preferencias.dashboard.avisosVisiveis} />

      {/* Dinheiro agora */}
      {blocoVisivel("dinheiro") && (
      <div className="grid grid-cols-2 gap-2">
        <div className="cartao p-4">
          <Link href="/financeiro" className="block active:opacity-80">
            <IconeChip icone={Wallet} cor="teal" className="mb-2" />
            <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">Saldo em caixa</p>
            <p className={`mt-1 text-lg font-extrabold tabular-nums ${saldoTotal < 0 ? "text-rose-600" : "text-neutral-900"}`}>{formatCurrency(saldoTotal)}</p>
          </Link>
          <div className="flex items-center justify-between gap-2">
            <Link href="/financeiro" className="text-[11px] text-neutral-400">Ver o financeiro →</Link>
            <AjustarSaldoLink />
          </div>
        </div>
        <Link href="/pendencias" className="cartao p-4 active:bg-neutral-50">
          <IconeChip icone={HandCoins} cor="ambar" className="mb-2" />
          <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">A receber</p>
          <p className={`mt-1 text-lg font-extrabold tabular-nums ${pendencias.total > 0 ? "text-amber-600" : "text-neutral-900"}`}>{formatCurrency(pendencias.total)}</p>
          <p className="truncate text-[11px] text-neutral-400">
            {pendencias.clientes.length === 0
              ? "Ninguém devendo"
              : `${pendencias.clientes.length} ${pendencias.clientes.length === 1 ? "cliente" : "clientes"} · mais antigo ${pendencias.maiorAtraso}d`}
          </p>
        </Link>
      </div>
      )}

      {blocoVisivel("previsao") && <PrevisaoCaixaCard p30={previsao30} p60={previsao60} />}

      {blocoVisivel("radar") && <OpportunityRadar freeDays={freeDays} citiesInRoute={citiesInRoute} leads={dormantLeads ?? []} />}

      {blocoVisivel("proximos") && proximosDias.length > 0 && (
        <section className="cartao p-4">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">Próximos dias</p>
            <Link href="/agenda" className="flex items-center gap-1 text-xs font-semibold text-brand-teal-dark">
              <CalendarDays size={13} /> Agenda
            </Link>
          </div>
          <ul className="space-y-2">
            {proximosDias.map(({ date, events }) => (
              <li key={date} className="flex gap-3">
                <Link href={linkDiaAgenda(date)} className="w-[86px] flex-shrink-0 pt-0.5 text-xs font-semibold text-neutral-500">
                  {date === todayStr ? "Hoje" : formatWeekdayDate(date)}
                </Link>
                <div className="min-w-0 flex-1 space-y-1">
                  {events.map((e) => (
                    <div key={e.id} className="flex items-center gap-2 text-sm">
                      <span className={`h-2 w-2 flex-shrink-0 rounded-full ${e.event_type === "hipro_1" ? "bg-brand-teal" : "bg-brand-blue"}`} />
                      <Link href={linkEvento(e.id)} className="flex-shrink-0 font-semibold text-neutral-900">
                        {e.event_type === "hipro_1" ? "HIPRO 1" : "HIPRO 2"}
                      </Link>
                      {e.clients?.name && (
                        <span className="min-w-0 truncate text-neutral-500">
                          <LinkCliente id={e.client_id}>{e.clients.name}</LinkCliente>
                        </span>
                      )}
                      {!e.confirmed && <span className="ml-auto h-2 w-2 flex-shrink-0 rounded-full bg-amber-400" title="não confirmado" />}
                    </div>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Números do período escolhido */}
      {blocoVisivel("numeros") && (
      <section className="space-y-3 pt-2">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm font-bold text-neutral-800">Números do período · {rotuloPeriodo}</p>
          <PeriodFilter padrao="mes" />
        </div>

        <div className="cartao p-4">
          <div className="grid grid-cols-2 gap-3">
            <Link href={`/locacoes?${periodQuery}`}>
              <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">Locações</p>
              <p className="mt-0.5 text-2xl font-extrabold tabular-nums text-neutral-900">{billableRentalsCount ?? 0}</p>
            </Link>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">Ticket médio</p>
              <p className="mt-0.5 text-2xl font-extrabold tabular-nums text-neutral-900">{formatCurrency(ticketMedio)}</p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5 text-[11.5px] font-semibold">
            <span className="rounded-full bg-brand-teal/10 px-2.5 py-1 text-brand-teal-dark">{concluidasCount ?? 0} concluídas</span>
            <span className="rounded-full bg-brand-pink/10 px-2.5 py-1 text-brand-pink-dark">{canceladasCount ?? 0} canceladas</span>
            <span className="rounded-full bg-brand-blue/10 px-2.5 py-1 text-brand-blue">{reagendadasCount} reagendadas</span>
          </div>

          {equipmentSummary.length > 0 && (
            <div className="mt-4 border-t border-neutral-100 pt-3">
              <p className="mb-2 text-[11px] text-neutral-500">
                Ocupação {rotuloOcupacao}: <span className="font-bold text-neutral-900">{Math.round(ocupacaoGeralPct * 100)}%</span>
              </p>
              <div className="grid grid-cols-2 gap-2">
                {equipmentSummary.map((eq) => (
                  <Link key={eq.id} href={`/dashboard/equipamentos/${eq.id}?${periodQuery}`} className="rounded-2xl bg-neutral-50 p-3 active:bg-neutral-100">
                    <p className="flex items-center gap-1.5 text-xs font-bold text-neutral-800">
                      <span className={`h-2 w-2 rounded-full ${EQUIPMENT_COLORS[eq.code] ?? "bg-neutral-400"}`} />
                      {eq.name}
                    </p>
                    <p className="mt-1 text-base font-extrabold tabular-nums text-brand-teal-dark">{formatCurrency(eq.receita)}</p>
                    <p className="text-[11px] text-neutral-500">
                      {eq.locacoes} {eq.locacoes === 1 ? "locação" : "locações"} · {Math.round(eq.ocupacao.pct * 100)}% ocupado
                    </p>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-neutral-200">
                      <div className="h-full rounded-full bg-brand-teal" style={{ width: `${Math.min(100, Math.round(eq.ocupacao.pct * 100))}%` }} />
                    </div>
                    {eq.pendente > 0 && <p className="mt-1 text-[11px] font-semibold text-amber-600">Em aberto {formatCurrency(eq.pendente)}</p>}
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>

        <DashboardCharts
          transactions={normalizedRows}
          inicio={from.toISOString().slice(0, 10)}
          ate={[to.toISOString().slice(0, 10), hojeLocal()].sort()[0]}
          rotuloPeriodo={rotuloPeriodo}
        />
      </section>
      )}
    </div>
  );
}
