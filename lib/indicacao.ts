// Programa de indicação (02/11/2026): regras puras, testadas em indicacao.test.ts.
// Quem indica ganha 10% quando a indicada faz a primeira locação de HIPRO; a
// indicada ganha 10% na primeira locação. Um desconto por locação, vale 90 dias.
// Os descontos nascem no banco (gatilhos da migration 2026-11-02-programa-indicacao.sql).

export const PERCENTUAL_INDICACAO = 10;
/** Da 5ª indicada que alugou em diante, quem indicou ganha 15% (03/12/2026, regra do dono). */
export const INDICACOES_PARA_SUBIR = 5;
export const PERCENTUAL_INDICACAO_NIVEL = 15;
/** Da 10ª indicada que alugou em diante, quem indicou ganha 20% (03/12/2026, regra do dono). */
export const INDICACOES_PARA_SUBIR_2 = 10;
export const PERCENTUAL_INDICACAO_NIVEL_2 = 20;

/** Níveis de quem indica: a partir de qual indicada que alugou vale cada percentual. */
export const NIVEIS_INDICACAO = [
  { aPartirDa: 1, percentual: PERCENTUAL_INDICACAO },
  { aPartirDa: INDICACOES_PARA_SUBIR, percentual: PERCENTUAL_INDICACAO_NIVEL },
  { aPartirDa: INDICACOES_PARA_SUBIR_2, percentual: PERCENTUAL_INDICACAO_NIVEL_2 },
] as const;

/** Percentual que a n-ésima indicada que alugou dá a quem indicou (n começa em 1). Igual ao gatilho do banco. */
export function percentualDaIndicacao(n: number): number {
  let pct: number = PERCENTUAL_INDICACAO;
  for (const nv of NIVEIS_INDICACAO) if (n >= nv.aPartirDa) pct = nv.percentual;
  return pct;
}

/**
 * Com `alugaram` indicadas que já alugaram: quanto vale a próxima, o próximo
 * nível (se houver) e quantas faltam alugar para a próxima já valer esse nível.
 */
export function nivelIndicacoes(alugaram: number): {
  percentualProxima: number;
  proximoPercentual: number | null;
  faltam: number;
  noNivel: boolean;
  maximo: boolean;
} {
  const n = Math.max(0, Math.floor(alugaram || 0));
  const percentualProxima = percentualDaIndicacao(n + 1);
  const proximo = NIVEIS_INDICACAO.find((nv) => nv.percentual > percentualProxima) ?? null;
  return {
    percentualProxima,
    proximoPercentual: proximo?.percentual ?? null,
    faltam: proximo ? proximo.aPartirDa - 1 - n : 0,
    noNivel: percentualProxima > PERCENTUAL_INDICACAO,
    maximo: !proximo,
  };
}

/**
 * Termômetro da cliente rumo aos 15% e aos 20% (tela "Minhas indicações"):
 * quanto já andou (0 a 1, até a 9ª que alugou), o título e o texto que mudam
 * com o progresso e, se há indicadas que ainda não alugaram, onde ela chegaria.
 */
export function progressoIndicacoes(alugaram: number, aguardando = 0): {
  meta: number;
  feitas: number;
  fracao: number;
  marcos: { posicao: number; percentual: number; atingido: boolean }[];
  percentualAtual: number;
  faltam: number;
  completo: boolean;
  titulo: string;
  texto: string;
  dica: string | null;
} {
  const meta = INDICACOES_PARA_SUBIR_2 - 1;
  const n = Math.max(0, Math.floor(alugaram || 0));
  const espera = Math.max(0, Math.floor(aguardando || 0));
  const nv = nivelIndicacoes(n);
  const feitas = Math.min(n, meta);
  const marcos = NIVEIS_INDICACAO.slice(1).map((m) => ({ posicao: m.aPartirDa - 1, percentual: m.percentual, atingido: n >= m.aPartirDa - 1 }));
  const plural = (k: number) => (k === 1 ? "1 indicação" : `${k} indicações`);
  let titulo: string;
  let texto: string;
  if (nv.maximo) {
    titulo = `Nível máximo: ${nv.percentualProxima}%!`;
    texto = `Cada colega que você indicar e alugar agora vale ${nv.percentualProxima}% de desconto para você.`;
  } else if (n === 0) {
    titulo = "Comece agora";
    texto = `Indique a primeira colega: quando ela alugar, você ganha ${PERCENTUAL_INDICACAO}% na sua próxima locação.`;
  } else if (nv.faltam === 1) {
    titulo = `Falta só 1 para os ${nv.proximoPercentual}%!`;
    texto = `Mais uma colega alugando e cada indicação seguinte passa a valer ${nv.proximoPercentual}% para você.`;
  } else if (nv.noNivel) {
    titulo = `Você está no nível ${nv.percentualProxima}%`;
    texto = `Faltam ${plural(nv.faltam)} para cada uma valer ${nv.proximoPercentual}%.`;
  } else if (n * 2 >= INDICACOES_PARA_SUBIR - 1) {
    titulo = "Você já está na metade!";
    texto = `Faltam ${plural(nv.faltam)} para cada uma valer ${nv.proximoPercentual}%.`;
  } else {
    titulo = "Bom começo!";
    texto = `Faltam ${plural(nv.faltam)} para cada uma valer ${nv.proximoPercentual}%.`;
  }
  let dica: string | null = null;
  if (!nv.maximo && espera > 0) {
    const colegas = espera === 1 ? "1 colega indicada ainda não alugou" : `${espera} colegas indicadas ainda não alugaram`;
    const se = espera === 1 ? "Se ela alugar" : "Se elas alugarem";
    const depois = nivelIndicacoes(n + espera);
    dica =
      depois.percentualProxima > nv.percentualProxima
        ? `${colegas}. ${se}, você chega aos ${depois.percentualProxima}%.`
        : `${colegas}. ${se}, ${depois.faltam === 1 ? "faltará só 1" : `faltarão só ${depois.faltam}`} para os ${nv.proximoPercentual}%.`;
  }
  return { meta, feitas, fracao: feitas / meta, marcos, percentualAtual: nv.percentualProxima, faltam: nv.faltam, completo: nv.maximo, titulo, texto, dica };
}

export const DIAS_LINK_INDICACAO = 7;



export interface DescontoIndicacao {
  id: string;
  client_id: string;
  tipo: "indicou" | "indicado";
  outro_client_id: string | null;
  percentual: number;
  valido_ate: string;
  usado_em: string | null;
  usado_rental_id: string | null;
  created_at: string;
}

export type SituacaoDesconto = "disponivel" | "usado" | "vencido";

export function situacaoDesconto(d: Pick<DescontoIndicacao, "usado_em" | "valido_ate">, hoje: string): SituacaoDesconto {
  if (d.usado_em) return "usado";
  return d.valido_ate < hoje ? "vencido" : "disponivel";
}

/** O desconto a usar agora: o disponível que vence primeiro (um por locação). */
export function descontoParaUsar<T extends Pick<DescontoIndicacao, "usado_em" | "valido_ate">>(lista: T[], hoje: string): T | null {
  const ok = lista.filter((d) => situacaoDesconto(d, hoje) === "disponivel");
  ok.sort((a, b) => a.valido_ate.localeCompare(b.valido_ate));
  return ok[0] ?? null;
}

const normalizar = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export interface ClienteParaIndicacao {
  id: string;
  name: string;
  display_name?: string | null;
  city?: string | null;
}

/**
 * Cadastros parecidos com o nome digitado de quem indicou: todas as palavras
 * do nome digitado aparecem no nome (ou no "como prefere ser chamada").
 * Os de nome exatamente igual vêm primeiro.
 */
export function candidatosIndicacao<T extends ClienteParaIndicacao>(nome: string, clientes: T[], ignorar?: string): T[] {
  const alvo = normalizar(nome);
  if (!alvo) return [];
  const palavras = alvo.split(" ");
  const achados = clientes.filter((c) => {
    if (c.id === ignorar) return false;
    const nomes = [normalizar(c.name), normalizar(c.display_name)];
    return nomes.some((n) => n && palavras.every((p) => n.split(" ").includes(p)));
  });
  const exato = (c: T) => (normalizar(c.name) === alvo || normalizar(c.display_name) === alvo ? 0 : 1);
  return achados.sort((a, b) => exato(a) - exato(b) || a.name.localeCompare(b.name, "pt-BR"));
}

/** Tempo que falta até o prazo, para a contagem regressiva do link. */
export function tempoRestante(expiraEm: string, agora: number): { dias: number; horas: number; minutos: number; segundos: number; acabou: boolean } {
  const ms = new Date(expiraEm).getTime() - agora;
  if (!Number.isFinite(ms) || ms <= 0) return { dias: 0, horas: 0, minutos: 0, segundos: 0, acabou: true };
  const s = Math.floor(ms / 1000);
  return { dias: Math.floor(s / 86400), horas: Math.floor((s % 86400) / 3600), minutos: Math.floor((s % 3600) / 60), segundos: s % 60, acabou: false };
}

/** Mensagem que a cliente recebe com o próprio link para indicar. */
// Curta e com emoji (pedido do dono, 15/12/2026: "chato de ler"; a arte já
// explica os degraus de 10, 15 e 20%, então o texto só dá o gancho).
export function mensagemLinkIndicacao(saudacao: string, link: string | null, opcoes: { encaminharAbaixo?: boolean } = {}): string {
  // encaminharAbaixo: o link vai na mensagem seguinte, pronta para ela
  // encaminhar às colegas (mensagemConviteColega), então aqui só se avisa.
  const fim = link
    ? opcoes.encaminharAbaixo
      ? ["Logo abaixo vai uma mensagem pronta com o seu link. É só encaminhar para as colegas 👇"]
      : [`É só mandar este link para ela (vale ${DIAS_LINK_INDICACAO} dias) 😉`, link]
    : ["Quer que eu te mande o seu link de indicação? 😉"];
  return [
    `${saudacao} 🎁`,
    `Agora cada colega que você indicar e alugar o HIPRO vira desconto para você: de ${PERCENTUAL_INDICACAO}% até ${PERCENTUAL_INDICACAO_NIVEL_2}% na sua próxima locação. E ela ainda ganha ${PERCENTUAL_INDICACAO}% na primeira.`,
    "",
    ...fim,
  ].join("\n");
}

export const rotuloTipo = (t: DescontoIndicacao["tipo"]) => (t === "indicou" ? "Por indicar" : "Por ter sido indicada");

// ---------------------------------------------------------------------------
// Avisos com urgência (05/11/2026): descontos perto de vencer e indicadas novas
// que ainda não receberam o primeiro contato.

const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/** Dias que faltam até a data (0 = hoje). Datas no formato AAAA-MM-DD. */
export function diasParaVencer(validoAte: string, hoje: string): number {
  const a = Date.UTC(+hoje.slice(0, 4), +hoje.slice(5, 7) - 1, +hoje.slice(8, 10));
  const b = Date.UTC(+validoAte.slice(0, 4), +validoAte.slice(5, 7) - 1, +validoAte.slice(8, 10));
  return Math.round((b - a) / 86400000);
}

export const DIAS_AVISO_VENCIMENTO = 3;

/** Descontos ainda disponíveis que vencem em até 3 dias (hoje incluso), o mais urgente primeiro. */
export function descontosVencendo<T extends Pick<DescontoIndicacao, "usado_em" | "valido_ate">>(lista: T[], hoje: string, limite = DIAS_AVISO_VENCIMENTO): (T & { dias: number })[] {
  return lista
    .filter((d) => situacaoDesconto(d, hoje) === "disponivel")
    .map((d) => ({ ...d, dias: diasParaVencer(d.valido_ate, hoje) }))
    .filter((d) => d.dias >= 0 && d.dias <= limite)
    .sort((a, b) => a.dias - b.dias || a.valido_ate.localeCompare(b.valido_ate));
}

/** "vence hoje", "vence amanhã (07/11)", "vence em 3 dias (09/11)". */
export function textoVencimento(dias: number, validoAte: string): string {
  if (dias <= 0) return "vence hoje";
  if (dias === 1) return `vence amanhã (${ddmm(validoAte)})`;
  return `vence em ${dias} dias (${ddmm(validoAte)})`;
}

/**
 * Mensagem de WhatsApp para quem tem desconto vencendo. Gatilhos: posse ("é seu"),
 * prazo concreto, perda ao expirar e um próximo passo fácil (escolher a data).
 */
export function mensagemDescontoVencendo(p: {
  saudacao: string;
  tipo: DescontoIndicacao["tipo"];
  dias: number;
  validoAte: string;
  outroNome?: string | null;
  /** Percentual do desconto (padrão 10%; quem indicou pode ter 15% ou 20%). */
  percentual?: number | null;
}): string {
  const pct = Number(p.percentual) > 0 ? Number(p.percentual) : PERCENTUAL_INDICACAO;
  const prazo = textoVencimento(p.dias, p.validoAte);
  const ultimo = p.dias <= 0 ? "Hoje é o último dia." : p.dias === 1 ? "Amanhã é o último dia." : "Faltam poucos dias.";
  if (p.tipo === "indicado") {
    return [
      `${p.saudacao} Tenho um presente guardado no seu nome: ${PERCENTUAL_INDICACAO}% de desconto na sua primeira locação do HIPRO${p.outroNome ? `, por indicação de ${p.outroNome}` : ""}.`,
      "",
      `Ele ${prazo}. ${ultimo} Depois disso ele expira e eu não consigo segurar.`,
      "",
      "Me diz a melhor data para você que eu já reservo com o desconto aplicado. As datas boas do mês costumam ir primeiro.",
    ].join("\n");
  }
  return [
    `${p.saudacao} Como agradecimento pela sua indicação${p.outroNome ? ` (${p.outroNome} já alugou)` : ""}, você tem ${String(pct).replace(".", ",")}% de desconto guardado na sua próxima locação do HIPRO.`,
    "",
    `Ele ${prazo}. ${ultimo} Depois disso ele expira.`,
    "",
    "Vamos garantir a sua próxima data enquanto ele vale? Me diz o dia que eu seguro para você.",
  ].join("\n");
}

/** Mensagem do primeiro contato com quem chegou por indicação (antes de esfriar). */
export function mensagemBoasVindasIndicacao(p: { saudacao: string; indicadora?: string | null; validoAte?: string | null }): string {
  const presente = p.validoAte
    ? `e isso já te garante ${PERCENTUAL_INDICACAO}% de desconto na sua primeira locação do HIPRO, válido até ${ddmm(p.validoAte)}`
    : `e isso já te garante ${PERCENTUAL_INDICACAO}% de desconto na sua primeira locação do HIPRO`;
  return [
    `${p.saudacao} Aqui é da Harmonize. Vi que você chegou por indicação${p.indicadora ? ` de ${p.indicadora}` : ""}, ${presente}.`,
    "",
    "Quem indica já viu de perto o resultado que o HIPRO entrega, e as agendas do mês costumam fechar rápido.",
    "",
    "Em qual cidade você atende e qual período fica melhor? Já te mando as datas livres para você escolher primeiro.",
  ].join("\n");
}

export interface IndicadaNova {
  id: string;
  created_at: string;
  is_client?: boolean | null;
}

/** Janela em que a indicada nova ainda pede o primeiro contato (dias desde o cadastro). */
export const DIAS_INDICADA_NOVA = 14;

/** Indicadas recentes, ainda leads, sem nenhum contato registrado depois do cadastro. */
export function indicadasSemContato<T extends IndicadaNova>(lista: T[], contatadas: Set<string>, hoje: string, janela = DIAS_INDICADA_NOVA): T[] {
  return lista
    .filter((c) => !c.is_client && !contatadas.has(c.id))
    .filter((c) => {
      const d = -diasParaVencer(c.created_at.slice(0, 10), hoje);
      return d >= 0 && d <= janela;
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** Resumo das indicações de uma cliente (funções minhas_indicacoes e indicacoes_da_cliente). */
export interface ResumoIndicacoes {
  codigo: string;
  alugaram: number;
  indicadas: { nome: string; desde: string; alugou_em: string | null; percentual: number | null }[];
  descontos: {
    id: string;
    tipo: DescontoIndicacao["tipo"];
    percentual: number;
    valido_ate: string;
    usado_em: string | null;
    usado_na_locacao: string | null;
    outro: string | null;
    criado_em: string;
  }[];
}

/** Texto que a cliente manda para a colega com o link dela (vai junto da arte do presente). */
// Texto que a cliente ENCAMINHA às colegas, escrito como se fosse ela
// falando (por isso sem saudação da Harmonize), com o link pessoal dela.
export function mensagemConviteColega(link: string): string {
  return [
    `Oi! 🎁 Tenho um presente para você: ${PERCENTUAL_INDICACAO}% de desconto na sua primeira locação do HIPRO com a Harmonize. Eu uso e recomendo!`,
    "",
    `É só tocar no meu link e fazer seu cadastro (vale ${DIAS_LINK_INDICACAO} dias):`,
    link,
  ].join("\n");
}

/** Dias digitados no "Prorrogar voucher" (1 a 365); null se não for um número válido. */
export function lerDiasProrrogar(texto: string | null | undefined): number | null {
  const n = Number(String(texto ?? "").replace(/\D/g, ""));
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : null;
}
