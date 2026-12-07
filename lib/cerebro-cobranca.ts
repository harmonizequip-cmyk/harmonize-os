// "O que ficou para trás" (pedido do dono, 07/12/2026): na primeira abertura do
// app no dia, o Cérebro aponta as clientes dos insights que ainda não foram
// chamadas e pergunta por quê. O motivo vira anotação da cliente (a IA lê no
// dossiê e na lente motivos_sem_contato) e decide se volta a cobrar.

import type { AtualizacaoInsight } from "./insights-atualizacao";

export type MotivoSemContato = "sem_tempo" | "esqueci" | "falei_por_fora" | "nao_faz_sentido" | "nao_responde" | "outro";

export const MOTIVOS_SEM_CONTATO: { id: MotivoSemContato; rotulo: string; voltaAmanha: boolean }[] = [
  { id: "sem_tempo", rotulo: "Não tive tempo", voltaAmanha: true },
  { id: "esqueci", rotulo: "Esqueci", voltaAmanha: true },
  { id: "falei_por_fora", rotulo: "Já falei com ela por fora", voltaAmanha: false },
  { id: "nao_responde", rotulo: "Ela não responde", voltaAmanha: false },
  { id: "nao_faz_sentido", rotulo: "Não faz sentido agora", voltaAmanha: false },
  { id: "outro", rotulo: "Outro motivo", voltaAmanha: false },
];

export const CHAVE_MOTIVOS = "harmonize-cerebro-motivos";
export const CHAVE_COBRADO_EM = "harmonize-cerebro-cobrado-em";
export const HORA_COBRAR = 6;

/** "insight|cliente" -> até quando não cobrar (null = não cobra mais por este insight). */
export type MotivosGuardados = Record<string, { motivo: MotivoSemContato; ate: string | null }>;

export function lerMotivos(bruto: string | null): MotivosGuardados {
  try {
    const o = bruto ? JSON.parse(bruto) : {};
    return o && typeof o === "object" && !Array.isArray(o) ? (o as MotivosGuardados) : {};
  } catch {
    return {};
  }
}

export interface ItemCobranca {
  insightId: string;
  titulo: string;
  dias: number;
  impacto: number;
  clientes: string[];
}

/** Insights de antes de hoje com clientes que ninguém chamou, nada aconteceu e não têm motivo valendo. */
export function itensParaCobrar(
  insights: { id: string; titulo: string; status: string; impacto: number; client_ids: string[]; contatos?: Record<string, string> | null }[],
  atualizacoes: Map<string, AtualizacaoInsight>,
  motivos: MotivosGuardados,
  hoje: string
): ItemCobranca[] {
  const itens: ItemCobranca[] = [];
  for (const i of insights) {
    if (i.status !== "novo") continue;
    const a = atualizacoes.get(i.id);
    if (!a || a.dias < 1) continue;
    const contatados = new Set(Object.keys(i.contatos ?? {}));
    const clientes = a.pendentes.filter((id) => {
      if (contatados.has(id)) return false;
      const m = motivos[`${i.id}|${id}`];
      if (!m) return true;
      return m.ate !== null && m.ate <= hoje;
    });
    if (clientes.length) itens.push({ insightId: i.id, titulo: i.titulo, dias: a.dias, impacto: i.impacto, clientes });
  }
  return itens.sort((x, y) => y.impacto - x.impacto || y.dias - x.dias);
}

/** Uma vez por dia, a partir das 6 h. */
export function deveCobrarHoje(cobradoEm: string | null, hoje: string, hora: number): boolean {
  return hora >= HORA_COBRAR && cobradoEm !== hoje;
}

export function anotacaoDoMotivo(titulo: string, motivo: MotivoSemContato, texto: string): string {
  const rot = MOTIVOS_SEM_CONTATO.find((m) => m.id === motivo)?.rotulo ?? "Outro motivo";
  const extra = texto.trim();
  return `Cérebro: não chamei para "${titulo}". Motivo: ${rot.toLowerCase()}${extra ? ` (${extra})` : ""}.`.slice(0, 1000);
}

export function guardarMotivo(m: MotivosGuardados, insightId: string, clientId: string, motivo: MotivoSemContato, amanha: string): MotivosGuardados {
  const volta = MOTIVOS_SEM_CONTATO.find((x) => x.id === motivo)?.voltaAmanha;
  return { ...m, [`${insightId}|${clientId}`]: { motivo, ate: volta ? amanha : null } };
}
