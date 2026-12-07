// Insights que envelhecem (pedido do dono, 07/12/2026): o insight é um retrato do
// dia em que foi gerado; passam os dias, a agenda mexe e ele fica defasado. Sem
// gastar IA, a tela confere o que aconteceu com cada cliente do insight DEPOIS
// que ele foi gerado (marcou atendimento, pagou, você já conversou) e mostra a
// data e a idade do insight. Na rodada nova, os antigos em que você não mexeu
// saem da lista (vão para Arquivados).

export type MudancaCliente = "marcou" | "pagou" | "conversou";

export interface EventoDepois {
  client_id: string;
  created_at: string;
  date_start: string;
  status: string | null;
  event_type: string | null;
  is_test: boolean | null;
}

export interface ConversaDepois {
  client_id: string;
  created_at: string;
}

export interface PagamentoDepois {
  client_id: string;
  created_at: string;
  valor: number;
}

export interface SituacaoCliente {
  clientId: string;
  mudanca: MudancaCliente | null;
  /** Data (AAAA-MM-DD) do que aconteceu: data do atendimento marcado ou do pagamento/conversa. */
  quando: string | null;
}

export interface AtualizacaoInsight {
  dias: number;
  desatualizado: boolean;
  clientes: SituacaoCliente[];
  marcaram: number;
  pagaram: number;
  conversaram: number;
  /** Clientes em que nada aconteceu ainda (as que continuam valendo para a fila). */
  pendentes: string[];
}

/** A partir de quantos dias o insight é tratado como antigo. */
export const DIAS_INSIGHT_ANTIGO = 7;

function diaDe(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

export function diasDesde(createdAt: string, hoje: string): number {
  return Math.max(0, Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${diaDe(createdAt)}T12:00:00Z`)) / 86_400_000));
}

/** "Gerado hoje", "Gerado ontem", "Gerado em 03/12 · há 4 dias". */
export function rotuloIdade(createdAt: string, hoje: string): string {
  const d = diaDe(createdAt);
  const dias = diasDesde(createdAt, hoje);
  if (dias === 0) return "Gerado hoje";
  if (dias === 1) return "Gerado ontem";
  return `Gerado em ${d.slice(8, 10)}/${d.slice(5, 7)} · há ${dias} dias`;
}

/** O que aconteceu com as clientes do insight depois que ele foi gerado. Prioridade: marcou, pagou, conversou. */
export function atualizacaoDoInsight(
  insight: { created_at: string; client_ids: string[] },
  hoje: string,
  eventos: EventoDepois[],
  conversas: ConversaDepois[],
  pagamentos: PagamentoDepois[]
): AtualizacaoInsight {
  const desde = Date.parse(insight.created_at);
  const depois = <T extends { client_id: string; created_at: string }>(l: T[], id: string) =>
    l.filter((x) => x.client_id === id && Date.parse(x.created_at) >= desde);
  const clientes: SituacaoCliente[] = (insight.client_ids ?? []).map((id) => {
    const ev = depois(eventos, id)
      .filter((e) => !e.is_test && e.status !== "cancelada" && e.event_type !== "outros")
      .sort((a, b) => a.date_start.localeCompare(b.date_start))[0];
    if (ev) return { clientId: id, mudanca: "marcou", quando: ev.date_start };
    const pg = depois(pagamentos, id).filter((p) => Number(p.valor) > 0).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (pg) return { clientId: id, mudanca: "pagou", quando: diaDe(pg.created_at) };
    const cv = depois(conversas, id).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (cv) return { clientId: id, mudanca: "conversou", quando: diaDe(cv.created_at) };
    return { clientId: id, mudanca: null, quando: null };
  });
  const dias = diasDesde(insight.created_at, hoje);
  return {
    dias,
    desatualizado: dias >= DIAS_INSIGHT_ANTIGO,
    clientes,
    marcaram: clientes.filter((c) => c.mudanca === "marcou").length,
    pagaram: clientes.filter((c) => c.mudanca === "pagou").length,
    conversaram: clientes.filter((c) => c.mudanca === "conversou").length,
    pendentes: clientes.filter((c) => c.mudanca === null).map((c) => c.clientId),
  };
}

/** "Desde então: 2 das 5 já marcaram, 1 pagou, você já falou com 1." Null se nada mudou ou não há clientes. */
export function fraseDaAtualizacao(a: AtualizacaoInsight): string | null {
  const total = a.clientes.length;
  if (!total) return null;
  const partes: string[] = [];
  if (a.marcaram) partes.push(`${a.marcaram} ${a.marcaram === 1 ? "já marcou" : "já marcaram"} atendimento`);
  if (a.pagaram) partes.push(`${a.pagaram} ${a.pagaram === 1 ? "pagou" : "pagaram"}`);
  if (a.conversaram) partes.push(`você já falou com ${a.conversaram}`);
  if (!partes.length) return null;
  const inicio = total > 1 ? `Desde então, das ${total} clientes: ` : "Desde então: ";
  return `${inicio}${partes.join(", ")}.`;
}

export const ROTULO_MUDANCA: Record<MudancaCliente, string> = {
  marcou: "marcou",
  pagou: "pagou",
  conversou: "já falou",
};

/** Insights que a rodada nova substitui: ainda na lista, gerados antes, sem contato pela fila. */
export function substituidosPelaRodada<T extends { id: string; status: string; created_at: string; contatos?: Record<string, string> | null }>(
  lista: T[],
  inicioDaRodada: string
): string[] {
  return lista
    .filter((i) => i.status === "novo" && i.created_at < inicioDaRodada && !Object.keys(i.contatos ?? {}).length)
    .map((i) => i.id);
}
