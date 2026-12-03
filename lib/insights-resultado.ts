// Cérebro 2.5 (03/12/2026): o "Fiz" vira resultado. Depois que o dono age num
// insight (toca em "Fiz" ou fala com as clientes pela fila), o Cérebro mede o
// que aconteceu com as clientes do insight: quem marcou atendimento novo
// (criado depois da ação, dentro de 30 dias) e quanto isso rendeu.
// Regras puras, testadas em lib/insights-resultado.test.ts.

import { hojeLocal, somarDias } from "./period";

export const JANELA_RESULTADO_DIAS = 30;

/** Quem a fila registrou como "chamada" no insight: client_id -> hora (ISO). */
export type ContatosInsight = Record<string, string>;

export interface InsightParaResultado {
  status: "novo" | "feito" | "arquivado";
  resolvido_em: string | null;
  client_ids: string[];
  contatos: ContatosInsight | null;
}

/** Atendimento das clientes do insight (agenda). */
export interface EventoResultado {
  client_id: string;
  created_at: string;
  status: string;
  is_test?: boolean | null;
  event_type: string;
  rental_id: string | null;
}

/** Valor que conta de cada locação (rentals_contabilizaveis). */
export interface LocacaoResultado {
  id: string;
  calculated_value: number | null;
  valor_deslocamento?: number | null;
  deslocamento_incluso_no_valor?: boolean | null;
}

export interface ResultadoInsight {
  /** Dia (Brasília) em que a medição começa. */
  inicio: string;
  /** Último dia da janela de 30 dias. */
  fim: string;
  /** Dias já passados da janela (0 a 30). */
  diasPassados: number;
  concluido: boolean;
  /** Quem entrou na conta: as chamadas pela fila ou, sem fila, todas do insight. */
  avaliadas: number;
  chamadasPelaFila: boolean;
  agendaram: string[];
  atendimentos: number;
  /** Atendimentos ainda sem locação finalizada (reserva marcada). */
  reservas: number;
  faturado: number;
}

const TIPOS_ATENDIMENTO = new Set(["hipro_1", "hipro_2", "mentoria"]);

function diaLocal(iso: string): string {
  return iso.length <= 10 ? iso : hojeLocal(new Date(iso));
}

function contatosValidos(c: ContatosInsight | null | undefined): [string, string][] {
  if (!c || typeof c !== "object") return [];
  return Object.entries(c).filter(([, v]) => typeof v === "string" && !Number.isNaN(Date.parse(v)));
}

/**
 * Hora em que a medição começa: o primeiro contato pela fila ou, sem fila, o "Fiz".
 * Sem nenhum dos dois (insight novo sem ação), não há resultado.
 */
export function inicioDaMedicao(i: InsightParaResultado): string | null {
  const horas = contatosValidos(i.contatos).map(([, v]) => v);
  if (i.status === "feito" && i.resolvido_em) horas.push(i.resolvido_em);
  if (!horas.length) return null;
  return horas.sort()[0];
}

/** Clientes medidas: as chamadas pela fila; sem fila, todas do insight (só com "Fiz"). */
export function clientesMedidas(i: InsightParaResultado): string[] {
  const chamadas = contatosValidos(i.contatos).map(([id]) => id);
  if (chamadas.length) return Array.from(new Set(chamadas));
  return i.status === "feito" ? Array.from(new Set(i.client_ids ?? [])) : [];
}

export function valorDaLocacao(l: LocacaoResultado): number {
  const base = Number(l.calculated_value ?? 0);
  const desl = l.deslocamento_incluso_no_valor ? 0 : Number(l.valor_deslocamento ?? 0);
  return base + desl;
}

export function resultadoDoInsight(
  i: InsightParaResultado,
  eventos: EventoResultado[],
  locacoes: LocacaoResultado[],
  hoje: string = hojeLocal()
): ResultadoInsight | null {
  const horaInicio = inicioDaMedicao(i);
  const medidas = clientesMedidas(i);
  if (!horaInicio || !medidas.length) return null;
  const inicio = diaLocal(horaInicio);
  const fim = somarDias(inicio, JANELA_RESULTADO_DIAS);
  const limite = Date.parse(`${fim}T23:59:59-03:00`);
  const comeco = Date.parse(horaInicio);
  const alvo = new Set(medidas);
  const valorPorId = new Map(locacoes.map((l) => [l.id, valorDaLocacao(l)]));

  const validos = eventos.filter((e) => {
    if (!alvo.has(e.client_id) || e.is_test || e.status === "cancelada" || !TIPOS_ATENDIMENTO.has(e.event_type)) return false;
    const t = Date.parse(e.created_at);
    return t >= comeco && t <= limite;
  });
  const agendaram = Array.from(new Set(validos.map((e) => e.client_id)));
  const rentalIds = new Set(validos.map((e) => e.rental_id).filter((r): r is string => !!r));
  const faturado = Array.from(rentalIds).reduce((s, id) => s + (valorPorId.get(id) ?? 0), 0);

  const passados = Math.max(0, Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${inicio}T12:00:00Z`)) / 86400000));
  return {
    inicio,
    fim,
    diasPassados: Math.min(JANELA_RESULTADO_DIAS, passados),
    concluido: passados >= JANELA_RESULTADO_DIAS,
    avaliadas: medidas.length,
    chamadasPelaFila: contatosValidos(i.contatos).length > 0,
    agendaram,
    atendimentos: validos.length,
    reservas: validos.filter((e) => !e.rental_id).length,
    faturado: Math.round(faturado * 100) / 100,
  };
}

export interface ResumoResultados {
  insights: number;
  pessoas: number;
  agendaram: number;
  faturado: number;
}

/** Soma dos resultados (cada cliente conta uma vez por insight). */
export function resumoDosResultados(resultados: (ResultadoInsight | null)[]): ResumoResultados {
  const r = resultados.filter((x): x is ResultadoInsight => !!x);
  return {
    insights: r.length,
    pessoas: r.reduce((s, x) => s + x.avaliadas, 0),
    agendaram: r.reduce((s, x) => s + x.agendaram.length, 0),
    faturado: Math.round(r.reduce((s, x) => s + x.faturado, 0) * 100) / 100,
  };
}

/** Frase curta do resultado para o cartão. */
export function fraseDoResultado(r: ResultadoInsight, moeda: (v: number) => string): string {
  const um = r.avaliadas === 1;
  const grupo = um
    ? r.chamadasPelaFila ? "a cliente que você chamou" : "a cliente deste insight"
    : r.chamadasPelaFila ? `das ${r.avaliadas} que você chamou` : `das ${r.avaliadas} clientes deste insight`;
  const prefixo = r.concluido ? "Em 30 dias: " : `Até agora (dia ${r.diasPassados} de 30): `;
  const n = r.agendaram.length;
  if (!n) return r.concluido ? `${prefixo}${um ? grupo + " não marcou" : "nenhuma " + grupo + " marcou"} atendimento.` : `${prefixo}ninguém marcou ainda.`;
  const marcou = um ? `${grupo} marcou` : `${n} ${grupo} ${n === 1 ? "marcou" : "marcaram"}`;
  const valor = r.faturado > 0 ? `, rendendo ${moeda(r.faturado)}` : "";
  const reservas = r.reservas > 0 ? ` (${r.reservas} ${r.reservas === 1 ? "reserva ainda por acontecer" : "reservas ainda por acontecer"})` : "";
  return `${prefixo}${marcou}${valor}${reservas}.`;
}
