// Fila de datas (06/12/2026, pedido do dono): para cada data pedida, quem
// pediu e em que ordem. Quem pediu primeiro tem a preferência. Fontes: as
// anotações da cliente (pedido pelo portal, datas do formulário e anotação de
// interesse com a data). "Desistiu" tira a pessoa da fila daquela data.

import { datasCitadas, falaDeDesistencia, falaDeInteresse } from "./interesse-anotacoes";

export interface AnotacaoFila {
  client_id: string;
  texto: string;
  created_at: string;
  origem: string;
}

export interface PosicaoFila {
  clientId: string;
  /** Quando pediu esta data pela primeira vez. */
  pediuEm: string;
  origem: string;
  texto: string;
}

/** Anotação que conta como pedido: portal e formulário sempre; as outras só falando de interesse. */
export function contaComoPedido(a: Pick<AnotacaoFila, "texto" | "origem">): boolean {
  if (a.origem === "campanha" || a.origem === "indicacao") return false;
  if (a.origem === "portal" || a.origem === "formulario") return true;
  return falaDeInteresse(a.texto);
}

/** Reserva de HIPRO da cliente (não cancelada), com quando foi marcada. */
export interface ReservaFila {
  client_id: string;
  created_at: string;
  date_start?: string | null;
  date_end?: string | null;
}

const MANTER = /^\s*manter na fila/i;

/** Texto da anotação que põe a pessoa de volta na fila (guarda a posição de antes). */
export function anotacaoManterNaFila(datas: string[]): string {
  const t = [...datas].sort().map((d) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`);
  return `Manter na fila de espera: ${t.join(", ")}.`;
}

export interface FilaCompleta {
  /** Data → quem está na fila, por ordem de pedido. */
  filas: Map<string, PosicaoFila[]>;
  /** Data → quem saiu da fila dessa data porque marcou reserva em outra (dá para pôr de volta). */
  sairamPorReserva: Map<string, PosicaoFila[]>;
}

/**
 * Datas futuras (depois de hoje) com a fila de cada uma, por ordem de pedido.
 * Pedir a mesma data de novo não muda a posição; desistir tira e, se pedir
 * outra vez depois, volta para o fim. Marcar uma reserva (pedido do dono,
 * 06/12/2026) tira a pessoa de todas as filas: ela já escolheu a data. A
 * anotação "Manter na fila de espera: dd/mm/aaaa" põe de volta na posição de
 * antes; outro pedido depois da reserva entra no fim.
 */
export function filaCompleta(anotacoes: AnotacaoFila[], hoje: string, reservas: ReservaFila[] = []): FilaCompleta {
  const filas = new Map<string, Map<string, PosicaoFila>>();
  const saiu = new Map<string, Map<string, PosicaoFila>>(); // data → cliente → posição de antes
  type Evento = { em: string; reserva?: ReservaFila; anotacao?: AnotacaoFila };
  const eventos: Evento[] = [
    ...anotacoes.map((a) => ({ em: a.created_at, anotacao: a })),
    ...reservas.map((r) => ({ em: r.created_at, reserva: r })),
  ].sort((x, y) => x.em.localeCompare(y.em));
  for (const ev of eventos) {
    if (ev.reserva) {
      const r = ev.reserva;
      const ini = r.date_start ?? "";
      const fim = r.date_end && r.date_end > ini ? r.date_end : ini;
      for (const [d, fila] of filas) {
        const p = fila.get(r.client_id);
        if (!p) continue;
        fila.delete(r.client_id);
        // A data que ela reservou não volta; as outras ficam guardadas para pôr de volta.
        if (!(ini && d >= ini && d <= fim)) {
          const m = saiu.get(d) ?? new Map<string, PosicaoFila>();
          m.set(r.client_id, p);
          saiu.set(d, m);
        }
      }
      continue;
    }
    const a = ev.anotacao!;
    const datas = datasCitadas(a.texto, a.created_at.slice(0, 10)).filter((d) => d > hoje);
    if (datas.length === 0) continue;
    if (falaDeDesistencia(a.texto)) {
      for (const d of datas) {
        filas.get(d)?.delete(a.client_id);
        saiu.get(d)?.delete(a.client_id);
      }
      continue;
    }
    const manter = MANTER.test(a.texto);
    if (!manter && !contaComoPedido(a)) continue;
    for (const d of datas) {
      const fila = filas.get(d) ?? new Map<string, PosicaoFila>();
      if (!fila.has(a.client_id)) {
        const antes = manter ? saiu.get(d)?.get(a.client_id) : undefined;
        fila.set(a.client_id, antes ?? { clientId: a.client_id, pediuEm: a.created_at, origem: a.origem, texto: a.texto.trim() });
      }
      saiu.get(d)?.delete(a.client_id);
      filas.set(d, fila);
    }
  }
  const ordenar = (m: Map<string, Map<string, PosicaoFila>>) => {
    const saida = new Map<string, PosicaoFila[]>();
    for (const d of [...m.keys()].sort()) {
      const lista = [...m.get(d)!.values()].sort((a, b) => a.pediuEm.localeCompare(b.pediuEm));
      if (lista.length) saida.set(d, lista);
    }
    return saida;
  };
  return { filas: ordenar(filas), sairamPorReserva: ordenar(saiu) };
}

/** Só as filas (ver filaCompleta). */
export function filaPorData(anotacoes: AnotacaoFila[], hoje: string, reservas: ReservaFila[] = []): Map<string, PosicaoFila[]> {
  return filaCompleta(anotacoes, hoje, reservas).filas;
}

/** Datas em que a cliente estava na fila antes desta reserva (para perguntar se alguma fica). */
export function datasNaFilaDaCliente(clientId: string, anotacoes: AnotacaoFila[], hoje: string, reservasAntes: ReservaFila[], excluir: string[] = []): string[] {
  const { filas } = filaCompleta(anotacoes, hoje, reservasAntes);
  return [...filas.entries()].filter(([d, l]) => !excluir.includes(d) && l.some((p) => p.clientId === clientId)).map(([d]) => d);
}

/** "Portal", "Formulário" ou "Anotação". */
export function rotuloOrigemPedido(origem: string): string {
  if (origem === "portal") return "Pelo portal";
  if (origem === "formulario") return "Pelo formulário";
  if (origem === "voz") return "Anotação por voz";
  return "Anotação";
}

/** Posição em texto: 1ª, 2ª... */
export function posicao(n: number): string {
  return `${n}ª`;
}

/** Mensagem para quem está na vez quando a data está livre. */
export function mensagemDataNaFila(saudacao: string, data: string): string {
  const dm = `${data.slice(8, 10)}/${data.slice(5, 7)}`;
  return `${saudacao} Você me pediu o dia ${dm} e ele está livre para você. Quer que eu já reserve o HIPRO?`;
}

/** Evento disparado ao criar uma reserva; o ManterNaFilaHost pergunta se alguma outra data fica na fila. */
export const EVENTO_RESERVA_CRIADA = "harmonize:reserva-criada";

export function avisarReservaCriada(d: { clientId: string; nome: string; data: string; ate?: string | null }) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(EVENTO_RESERVA_CRIADA, { detail: d }));
}
