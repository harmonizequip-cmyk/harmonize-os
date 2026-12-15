// Tirar da fila de datas (15/12/2026, pedido do dono): quando a cliente desiste
// de uma data (ou de todas), o dono toca em "Tirar da fila" e o app grava uma
// anotação de desistência. A fila (filaCompleta), o Encaixe (interessesAnotados)
// e os avisos do celular já leem "desistiu ... dd/mm/aaaa" e tiram a pessoa
// daquelas datas. Apagar essa anotação na ficha devolve a posição de antes.

import { datasCitadas, falaDeDesistencia } from "./interesse-anotacoes";
import type { AnotacaoFila, Oferta } from "./fila-datas";

function br(d: string) {
  return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
}

/** Texto da anotação que tira a cliente da fila dessas datas. */
export function anotacaoTirarDaFila(datas: string[]): string {
  const lista = [...new Set(datas)].sort().map(br);
  return `Desistiu da fila de espera (tirada pela Harmonize) das datas: ${lista.join(", ")}.`;
}

/**
 * Tira as ofertas de data livre (prazo de 24 h) de quem desistiu daquela data
 * depois de ser avisada, para o aviso de prazo não continuar cobrando.
 */
export function semOfertasDesistidas(ofertas: Oferta[], anotacoes: Pick<AnotacaoFila, "client_id" | "texto" | "created_at">[]): Oferta[] {
  const desistencias = anotacoes
    .filter((a) => falaDeDesistencia(a.texto))
    .map((a) => ({ client_id: a.client_id, em: a.created_at, datas: datasCitadas(a.texto, a.created_at.slice(0, 10)) }));
  if (desistencias.length === 0) return ofertas;
  return ofertas.filter((o) => !desistencias.some((d) => d.client_id === o.client_id && d.em > o.em && d.datas.includes(o.data)));
}

/** Datas (futuras) em que a cliente está na fila, em ordem. */
export function datasDaCliente(datas: { data: string; fila: { clientId: string }[] }[], clientId: string): string[] {
  return datas.filter((d) => d.fila.some((p) => p.clientId === clientId)).map((d) => d.data).sort();
}

export interface DataDaCliente<S> {
  data: string;
  /** Posição na fila desta data (1 = preferência). */
  posicao: number;
  total: number;
  situacao: S;
}

export interface ClienteNaFila<P, S> {
  clientId: string;
  pessoa: P;
  /** Primeiro pedido dela entre as datas da fila. */
  pediuEm: string;
  datas: DataDaCliente<S>[];
}

/**
 * Visão "Por cliente" da fila (15/12/2026, pedido do dono: mais controle sobre
 * os interesses): cada pessoa com todas as datas em que está esperando e a
 * posição em cada uma. Ordem: quem tem a data mais próxima primeiro.
 */
export function filaPorCliente<P extends { clientId: string; pediuEm: string }, S>(
  datas: { data: string; situacao: S; fila: P[] }[]
): ClienteNaFila<P, S>[] {
  const mapa = new Map<string, ClienteNaFila<P, S>>();
  for (const d of [...datas].sort((a, b) => a.data.localeCompare(b.data))) {
    d.fila.forEach((p, i) => {
      const atual = mapa.get(p.clientId) ?? { clientId: p.clientId, pessoa: p, pediuEm: p.pediuEm, datas: [] };
      if (p.pediuEm < atual.pediuEm) atual.pediuEm = p.pediuEm;
      atual.datas.push({ data: d.data, posicao: i + 1, total: d.fila.length, situacao: d.situacao });
      mapa.set(p.clientId, atual);
    });
  }
  return [...mapa.values()].sort((a, b) => a.datas[0].data.localeCompare(b.datas[0].data) || a.pediuEm.localeCompare(b.pediuEm));
}
