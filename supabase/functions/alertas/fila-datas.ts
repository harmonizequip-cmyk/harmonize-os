// Fila de datas (06/12/2026, pedido do dono): para cada data pedida, quem
// pediu e em que ordem. Quem pediu primeiro tem a preferência. Fontes: as
// anotações da cliente (pedido pelo portal, datas do formulário e anotação de
// interesse com a data). "Desistiu" tira a pessoa da fila daquela data.

import { datasCitadas, falaDeDesistencia, falaDeInteresse } from "./interesse-anotacoes.ts";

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

/**
 * Anotação que conta como pedido: portal e formulário sempre; a da IA do
 * WhatsApp quando é o pedido ("Pediu pelo WhatsApp as datas: ..."); as outras
 * só falando de interesse.
 */
export function contaComoPedido(a: Pick<AnotacaoFila, "texto" | "origem">): boolean {
  if (a.origem === "campanha" || a.origem === "indicacao") return false;
  if (a.origem === "portal" || a.origem === "formulario") return true;
  if (a.origem === "whatsapp" && /^\s*pediu pelo whatsapp/i.test(a.texto)) return true;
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
 * antes; outro pedido depois da reserva entra no fim. Com `desde` antes de
 * hoje, entram também as datas entre `desde` e hoje.
 */
export function filaCompleta(anotacoes: AnotacaoFila[], hoje: string, reservas: ReservaFila[] = [], desde: string = hoje): FilaCompleta {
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
    // `desde` (padrão hoje) permite ler também as datas que já passaram (aviso de data que passou sem vaga).
    const datas = datasCitadas(a.texto, a.created_at.slice(0, 10)).filter((d) => d > desde);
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
  if (origem === "whatsapp") return "Pelo WhatsApp";
  if (origem === "formulario") return "Pelo formulário";
  if (origem === "voz") return "Anotação por voz";
  return "Anotação";
}

/** Posição em texto: 1ª, 2ª... */
export function posicao(n: number): string {
  return `${n}ª`;
}

// ------------------------------------------------------------
// Prazo de 24 horas (pedido do dono, 06/12/2026; o dono pode prorrogar por mais
// 24 quantas vezes quiser): quando o dono avisa que a data está livre, ela tem 24 horas para decidir e pagar a taxa de reserva.
// Sem isso, a data passa para a próxima pessoa da fila.
// ------------------------------------------------------------

export const PRAZO_HORAS = 24;

/** Fim do prazo (ISO) a partir de quando a data foi oferecida. */
export function fimDoPrazo(ofertaEm: string): string {
  return new Date(new Date(ofertaEm).getTime() + PRAZO_HORAS * 3600 * 1000).toISOString();
}

/** "07/12 às 14:30" no horário de Brasília. */
export function textoDataHora(iso: string): string {
  const d = new Date(iso);
  const dia = d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
  const hora = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  return `${dia} às ${hora}`;
}

/** Frase do prazo para a cliente. */
export function frasePrazo(ofertaEm: string, taxa?: number | null): string {
  const valor = taxa && taxa > 0 ? ` (${taxa.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })})` : "";
  return `Isso ainda não é uma reserva: para concluir a reserva, é necessário o pagamento da taxa de reserva${valor} em até ${PRAZO_HORAS} horas (até ${textoDataHora(fimDoPrazo(ofertaEm))}). Depois disso, a data passa para a próxima pessoa da fila.`;
}

/** Mensagem para quem está na vez quando a data está livre (com o prazo de 24 horas). */
export function mensagemDataNaFila(saudacao: string, data: string, agora: string = new Date().toISOString(), taxa?: number | null): string {
  const dm = `${data.slice(8, 10)}/${data.slice(5, 7)}`;
  return `${saudacao} Você me pediu o dia ${dm} e ele está livre para você. ${frasePrazo(agora, taxa)} Quer que eu já reserve o HIPRO?`;
}

const OFERTA = /^\s*avisei que o dia/i;

/**
 * Anotação gravada ao avisar que a data está livre. O prazo vai como hora
 * ("amanhã às 14:30"), sem outra data no texto, para não virar data pedida.
 */
export function anotacaoOferta(data: string, agora: string = new Date().toISOString()): string {
  const hora = new Date(agora).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  return `Avisei que o dia ${data.slice(8, 10)}/${data.slice(5, 7)}/${data.slice(0, 4)} está livre. Prazo de ${PRAZO_HORAS} horas para pagar a taxa e confirmar (até amanhã às ${hora}).`;
}

export interface Oferta {
  client_id: string;
  data: string;
  em: string;
  /** "prorrogacao" = mais 24 horas sobre o prazo; "combinado" = prazo combinado com ela (campo `ate`). */
  tipo?: "oferta" | "prorrogacao" | "combinado";
  ate?: string;
}

const COMBINADO = /^\s*combinei com ela o prazo do dia (\d{2})\/(\d{2})\/(\d{4}): até (\d{2})-(\d{2})-(\d{4}) às (\d{2}):(\d{2})/i;

/**
 * Anotação do prazo combinado (pedido do dono: "ela confirma na quarta").
 * O prazo vai como 09-12-2026 (com traço) para não virar data pedida.
 */
export function anotacaoPrazoCombinado(data: string, diaPrazo: string, hora: string): string {
  const [a, m, d] = diaPrazo.split("-");
  return `Combinei com ela o prazo do dia ${data.slice(8, 10)}/${data.slice(5, 7)}/${data.slice(0, 4)}: até ${d}-${m}-${a} às ${hora}.`;
}

/** Dia e hora (Brasília) para ISO. */
export function isoBrasilia(dia: string, hora: string): string {
  return new Date(`${dia}T${hora}:00-03:00`).toISOString();
}

/**
 * Prazo final: 24 horas depois da base; cada prorrogação soma 24 horas e o
 * prazo combinado substitui o que havia (na ordem em que foram anotados).
 */
export function prazoFinal(baseEm: string, eventos: Oferta[]): string {
  let fim = new Date(baseEm).getTime() + PRAZO_HORAS * 3600 * 1000;
  for (const e of [...eventos].filter((x) => x.em >= baseEm).sort((x, y) => x.em.localeCompare(y.em))) {
    if (e.tipo === "prorrogacao") fim += PRAZO_HORAS * 3600 * 1000;
    else if (e.tipo === "combinado" && e.ate) fim = new Date(e.ate).getTime();
  }
  return new Date(fim).toISOString();
}

const PRORROGA = /^\s*prorroguei o prazo do dia/i;

/** Anotação gravada ao prorrogar o prazo por mais 24 horas. */
export function anotacaoProrrogacao(data: string): string {
  return `Prorroguei o prazo do dia ${data.slice(8, 10)}/${data.slice(5, 7)}/${data.slice(0, 4)} por mais ${PRAZO_HORAS} horas.`;
}

/** Ofertas e prorrogações registradas nas anotações. */
export function ofertasDasAnotacoes(anotacoes: AnotacaoFila[]): Oferta[] {
  const saida: Oferta[] = [];
  for (const a of anotacoes) {
    const c = a.texto.match(COMBINADO);
    if (c) {
      saida.push({ client_id: a.client_id, data: `${c[3]}-${c[2]}-${c[1]}`, em: a.created_at, tipo: "combinado", ate: isoBrasilia(`${c[6]}-${c[5]}-${c[4]}`, `${c[7]}:${c[8]}`) });
      continue;
    }
    const tipo = OFERTA.test(a.texto) ? "oferta" : PRORROGA.test(a.texto) ? "prorrogacao" : null;
    if (!tipo) continue;
    const m = a.texto.match(/(\d{2})\/(\d{2})\/(\d{4})/);
    if (m) saida.push({ client_id: a.client_id, data: `${m[3]}-${m[2]}-${m[1]}`, em: a.created_at, tipo });
  }
  return saida;
}

/** Mensagem avisando o novo prazo depois de prorrogar. */
export function mensagemProrrogacao(saudacao: string, data: string, prazoAte: string): string {
  return `${saudacao} Prorroguei o seu prazo para o dia ${data.slice(8, 10)}/${data.slice(5, 7)}: você tem até ${textoDataHora(prazoAte)} para pagar a taxa de reserva e garantir a data. Depois disso, ela passa para a próxima pessoa da fila.`;
}

export type PessoaComPrazo<T extends PosicaoFila> = T & { ofertaEm: string | null; prazoAte: string | null; prazoVencido: boolean; prorrogacoes: number };

/**
 * Marca em cada pessoa da fila a última oferta daquela data e se o prazo de
 * 24 horas venceu. Quem deixou vencer perde a vez: vai para depois de quem
 * ainda está no prazo (continua na lista, o dono decide).
 */
export function aplicarPrazos<T extends PosicaoFila>(data: string, fila: T[], ofertas: Oferta[], agora: string): PessoaComPrazo<T>[] {
  const comPrazo = fila.map((p) => {
    const dela = ofertas.filter((o) => o.client_id === p.clientId && o.data === data && o.em >= p.pediuEm);
    const ultima = dela.filter((o) => (o.tipo ?? "oferta") === "oferta").reduce<string | null>((m, o) => (m && m > o.em ? m : o.em), null);
    const prorrogacoes = ultima ? dela.filter((o) => o.tipo !== "oferta" && o.tipo !== undefined && o.em >= ultima).length : 0;
    const prazoAte = ultima ? prazoFinal(ultima, dela) : null;
    return { ...p, ofertaEm: ultima, prazoAte, prorrogacoes, prazoVencido: !!prazoAte && new Date(agora) > new Date(prazoAte) };
  });
  return [...comPrazo.filter((p) => !p.prazoVencido), ...comPrazo.filter((p) => p.prazoVencido)];
}

/** Evento disparado ao criar uma reserva; o ManterNaFilaHost pergunta se alguma outra data fica na fila. */
export const EVENTO_RESERVA_CRIADA = "harmonize:reserva-criada";

export function avisarReservaCriada(d: { clientId: string; nome: string; data: string; ate?: string | null }) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(EVENTO_RESERVA_CRIADA, { detail: d }));
}

// ------------------------------------------------------------
// Aviso do prazo (pedido do dono, 06/12/2026): quando o prazo de 24 horas
// está acabando (6 horas ou menos) ou venceu sem pagamento, o dono é avisado
// para chamar a cliente e saber se ela fica com a data. Vale para a data
// oferecida pela fila (anotação "Avisei que o dia...") e para a pré-reserva
// com a taxa pendente (prazo contado de quando foi marcada).
// ------------------------------------------------------------

export const AVISAR_COM_HORAS = 6;
/** Depois de vencido, o aviso fica por este tempo (depois disso o dono já decidiu). */
const AVISO_VENCIDO_HORAS = 48;

export interface PrazoParaAvisar {
  clientId: string;
  data: string;
  prazoAte: string;
  vencido: boolean;
  /** Horas que faltam (negativo = vencido há tantas horas). */
  horas: number;
  origem: "fila" | "pre_reserva";
  eventId: string | null;
}

export function prazosParaAvisar(p: {
  ofertas: Oferta[];
  /** Pré-reservas de HIPRO com a taxa pendente. */
  preReservas: { id: string; client_id: string; date_start: string; created_at: string }[];
  /** Todas as reservas de HIPRO (para tirar a oferta da fila de quem já reservou depois dela). */
  reservas: { client_id: string; created_at: string }[];
  agora: string;
  hoje: string;
}): PrazoParaAvisar[] {
  const agoraMs = new Date(p.agora).getTime();
  const saida: PrazoParaAvisar[] = [];
  const prazo = (base: string, clientId: string, data: string) =>
    new Date(prazoFinal(base, p.ofertas.filter((o) => o.client_id === clientId && o.data === data && o.tipo && o.tipo !== "oferta"))).getTime();
  const incluir = (clientId: string, data: string, fim: number, origem: PrazoParaAvisar["origem"], eventId: string | null) => {
    const horas = (fim - agoraMs) / 3600000;
    if (data <= p.hoje || horas > AVISAR_COM_HORAS || horas < -AVISO_VENCIDO_HORAS) return;
    saida.push({ clientId, data, prazoAte: new Date(fim).toISOString(), vencido: horas < 0, horas, origem, eventId });
  };
  // Oferta da fila: a última por pessoa e data, se ela não reservou depois.
  const ultimas = new Map<string, Oferta>();
  for (const o of p.ofertas) {
    if ((o.tipo ?? "oferta") !== "oferta") continue;
    const k = `${o.client_id}|${o.data}`;
    if (!ultimas.has(k) || ultimas.get(k)!.em < o.em) ultimas.set(k, o);
  }
  for (const o of ultimas.values()) {
    if (p.reservas.some((r) => r.client_id === o.client_id && r.created_at >= o.em)) continue;
    incluir(o.client_id, o.data, prazo(o.em, o.client_id, o.data), "fila", null);
  }
  for (const r of p.preReservas) incluir(r.client_id, r.date_start, prazo(r.created_at, r.client_id, r.date_start), "pre_reserva", r.id);
  return saida.sort((a, b) => a.prazoAte.localeCompare(b.prazoAte));
}

/** "faltam 3 h", "falta 40 min", "venceu há 2 h". */
export function textoHoras(horas: number): string {
  const abs = Math.abs(horas);
  const t = abs < 1 ? `${Math.max(1, Math.round(abs * 60))} min` : `${Math.round(abs)} h`;
  if (horas < 0) return `venceu há ${t}`;
  return abs < 1 || Math.round(abs) === 1 ? `falta ${t}` : `faltam ${t}`;
}

/** Lembrete para a cliente quando o prazo está acabando ou venceu. */
export function mensagemLembretePrazo(saudacao: string, data: string, prazoAte: string, vencido: boolean): string {
  const dm = `${data.slice(8, 10)}/${data.slice(5, 7)}`;
  return vencido
    ? `${saudacao} O prazo para garantir o dia ${dm} terminou (${textoDataHora(prazoAte)}) e ainda não recebi a taxa de reserva. Você ainda vai ficar com a data? Se não, já passo para a próxima pessoa da fila.`
    : `${saudacao} Passando para lembrar: o dia ${dm} está separado para você até ${textoDataHora(prazoAte)}. Para garantir, falta só o pagamento da taxa de reserva. Vai ficar com a data?`;
}
