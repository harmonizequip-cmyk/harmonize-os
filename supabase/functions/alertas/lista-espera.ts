// Lista de espera (08/12/2026, pedido do dono: "tenho medo dos clientes
// acharem que já agendaram"). Interesse em data NUNCA é reserva: toda vez que o
// dono anota um interesse, a cliente recebe no WhatsApp uma mensagem fixa que
// diz isso com todas as letras e que, para concluir a reserva, é preciso pagar
// a taxa. O app guarda se a mensagem foi mandada; sem ela, o pedido fica como
// "cliente não avisada" na Fila de datas e no Dashboard.
//
// Tudo vive nas anotações da cliente (cliente_anotacoes), como o resto da fila
// (lib/fila-datas.ts), sem tabela nova:
//   "Interesse em data (lista de espera, ainda não é reserva): 15/01/2027."
//       conta como pedido (fala de interesse e cita a data).
//   "Cliente avisada da lista de espera (ainda não é reserva): 15-01-2027."
//       a data vai com traço, de propósito, para não virar data pedida.

import { textoDataHora, fimDoPrazo, PRAZO_HORAS, type AnotacaoFila } from "./fila-datas.ts";

const DIA_SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

function dm(d: string) {
  return `${d.slice(8, 10)}/${d.slice(5, 7)}`;
}

function dmComDia(d: string) {
  const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
  return `${dm(d)} (${DIA_SEMANA[dow]})`;
}

function dmy(d: string) {
  return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
}

function juntar(lista: string[]): string {
  if (lista.length <= 1) return lista.join("");
  return `${lista.slice(0, -1).join(", ")} e ${lista[lista.length - 1]}`;
}

/** "R$ 250,00". */
export function reaisTaxa(v: number): string {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** Texto da anotação do interesse (entra na Fila de datas e no Encaixe). */
export function anotacaoInteresse(datas: string[], observacao?: string | null): string {
  const obs = (observacao ?? "").replace(/\s+/g, " ").trim();
  const lista = [...datas].sort().map(dmy).join(", ");
  return `Interesse em data (lista de espera, ainda não é reserva): ${lista}.${obs ? ` Obs.: ${obs}` : ""}`;
}

const AVISO = /^\s*cliente avisada da lista de espera/i;

/** Anotação gravada quando o dono confirma que mandou a mensagem da lista de espera. */
export function anotacaoAvisoListaEspera(datas: string[]): string {
  const lista = [...datas].sort().map((d) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`).join(", ");
  return `Cliente avisada da lista de espera (ainda não é reserva): ${lista}.`;
}

/** Cliente e data → quando ela foi avisada de que está na lista de espera. */
export function avisosListaEspera(anotacoes: Pick<AnotacaoFila, "client_id" | "texto" | "created_at">[]): Map<string, string> {
  const mapa = new Map<string, string>();
  for (const a of anotacoes) {
    if (!AVISO.test(a.texto)) continue;
    for (const m of a.texto.matchAll(/(\d{2})-(\d{2})-(\d{4})/g)) {
      const k = `${a.client_id}|${m[3]}-${m[2]}-${m[1]}`;
      if (!mapa.has(k) || new Date(mapa.get(k)!).getTime() < new Date(a.created_at).getTime()) mapa.set(k, a.created_at);
    }
  }
  return mapa;
}

/**
 * Se a cliente já foi avisada sobre aquele pedido: mensagem da lista de espera
 * depois do pedido, ou a data já oferecida a ela ("está livre", com o prazo).
 */
export function clienteAvisada(p: { clientId: string; data: string; pediuEm: string; ofertaEm?: string | null }, avisos: Map<string, string>): boolean {
  if (p.ofertaEm) return true;
  const em = avisos.get(`${p.clientId}|${p.data}`);
  return !!em && new Date(em).getTime() >= new Date(p.pediuEm).getTime();
}

/** Frase fixa: o que falta para virar reserva. */
export function fraseConcluirReserva(taxa?: number | null): string {
  return `Para concluir a reserva, é necessário o pagamento da taxa de reserva${taxa && taxa > 0 ? ` (${reaisTaxa(taxa)})` : ""}.`;
}

/**
 * Mensagem para a cliente ao anotar o interesse. As datas ocupadas vão para a
 * lista de espera; as livres são oferecidas com o prazo de 24 horas. Nos dois
 * casos fica escrito que ainda NÃO é reserva e que a reserva só se conclui com o
 * pagamento da taxa.
 */
export function mensagemListaEspera(p: {
  saudacao: string;
  ocupadas: string[];
  livres: string[];
  /** Datas livres que outra pessoa pediu antes: ela entra na espera atrás. */
  comFila?: string[];
  taxa?: number | null;
  agora?: string;
}): string {
  const agora = p.agora ?? new Date().toISOString();
  const partes: string[] = [p.saudacao];
  const ocup = [...p.ocupadas].sort();
  const livres = [...p.livres].sort();
  if (ocup.length > 0) {
    const um = ocup.length === 1;
    partes.push(
      `Anotei seu interesse ${um ? "no dia" : "nos dias"} ${juntar(ocup.map(dmComDia))}. ${um ? "Essa data está ocupada" : "Essas datas estão ocupadas"} no momento, então você entrou na *lista de espera*: se ${um ? "ela ficar livre" : "alguma ficar livre"}, te aviso aqui primeiro.`
    );
  }
  const fila = [...(p.comFila ?? [])].sort();
  if (fila.length > 0) {
    const um = fila.length === 1;
    partes.push(
      `${um ? "O dia" : "Os dias"} ${juntar(fila.map(dmComDia))} já ${um ? "foi pedido" : "foram pedidos"} por outra pessoa antes de você, então você entrou na *lista de espera*: se ela não confirmar, te aviso aqui.`
    );
  }
  if (livres.length > 0) {
    const um = livres.length === 1;
    partes.push(
      `${um ? "O dia" : "Os dias"} ${juntar(livres.map(dmComDia))} ${um ? "está livre" : "estão livres"} agora e ${um ? "fica separado" : "ficam separados"} para você por ${PRAZO_HORAS} horas (até ${textoDataHora(fimDoPrazo(agora))}).`
    );
  }
  partes.push(`⚠\uFE0F Atenção: isso ainda *NÃO é uma reserva*. ${fraseConcluirReserva(p.taxa)} A data só fica garantida depois do pagamento.`);
  partes.push(livres.length > 0 ? "Quer que eu já reserve?" : "Qualquer dúvida, é só me chamar.");
  return partes.join("\n\n");
}

export type SituacaoInteresse = "livre_avisar" | "avisada_prazo" | "prazo_vencido" | "esperando" | "saiu_reservou";

export function rotuloSituacaoInteresse(s: SituacaoInteresse): string {
  switch (s) {
    case "livre_avisar":
      return "Data livre: avisar a cliente";
    case "avisada_prazo":
      return "Avisada que está livre, no prazo";
    case "prazo_vencido":
      return "Prazo para pagar vencido";
    case "esperando":
      return "Esperando vaga";
    case "saiu_reservou":
      return "Reservou outra data";
  }
}

/** Situação de um pedido na lista (para a visão por cliente). */
export function situacaoInteresse(p: { atende: boolean; ofertaEm?: string | null; prazoVencido?: boolean; saiu?: boolean }): SituacaoInteresse {
  if (p.saiu) return "saiu_reservou";
  if (p.ofertaEm) return p.prazoVencido ? "prazo_vencido" : "avisada_prazo";
  return p.atende ? "livre_avisar" : "esperando";
}

/** Para a cliente ainda não avisada, a data é ofertada se livre (com o prazo); senão, lista de espera. */
export function separarPorSituacao(datas: { data: string; atende: boolean }[]): { livres: string[]; ocupadas: string[] } {
  return {
    livres: datas.filter((d) => d.atende).map((d) => d.data),
    ocupadas: datas.filter((d) => !d.atende).map((d) => d.data),
  };
}

/** Evento que abre o "Anotar interesse em data" (components/AnotarInteresseHost.tsx). */
export const EVENTO_ANOTAR_INTERESSE = "harmonize:anotar-interesse";

export function abrirAnotarInteresse(d: { clientId?: string | null; nome?: string | null } = {}) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(EVENTO_ANOTAR_INTERESSE, { detail: d }));
}

// ------------------------------------------------------------
// Outra pessoa quer a mesma data (08/12/2026, pedido do dono): quando uma
// segunda cliente pede um dia que outra já pediu, o dono é avisado para
// perguntar à primeira se ela vai ficar com a data. Com a data livre, a
// mensagem já dá as 24 horas para pagar a taxa (vale como oferta); ocupada,
// só confirma se ela continua na espera. A anotação leva a data com traço
// para não virar data pedida nem oferta.
// ------------------------------------------------------------

const DISPUTA = /^\s*avisei que outra pessoa/i;

export function anotacaoDisputa(data: string): string {
  return `Avisei que outra pessoa também quer o dia ${data.slice(8, 10)}-${data.slice(5, 7)}-${data.slice(0, 4)} (a preferência é dela).`;
}

/** Cliente e data → quando ela foi avisada de que outra pessoa quer a data. */
export function avisosDisputa(anotacoes: Pick<AnotacaoFila, "client_id" | "texto" | "created_at">[]): Map<string, string> {
  const mapa = new Map<string, string>();
  for (const a of anotacoes) {
    if (!DISPUTA.test(a.texto)) continue;
    const m = a.texto.match(/(\d{2})-(\d{2})-(\d{4})/);
    if (!m) continue;
    const k = `${a.client_id}|${m[3]}-${m[2]}-${m[1]}`;
    if (!mapa.has(k) || new Date(mapa.get(k)!).getTime() < new Date(a.created_at).getTime()) mapa.set(k, a.created_at);
  }
  return mapa;
}

/** Mensagem para quem pediu primeiro, quando outra pessoa pede a mesma data. */
export function mensagemOutraInteressada(p: { saudacao: string; data: string; livre: boolean; taxa?: number | null; agora?: string; prazoAte?: string | null }): string {
  const agora = p.agora ?? new Date().toISOString();
  const dia = dmComDia(p.data);
  if (p.livre && p.prazoAte)
    return [
      p.saudacao,
      `Outra pessoa também pediu o dia ${dia}. A preferência continua sua até ${textoDataHora(p.prazoAte)}, o prazo para o pagamento da taxa de reserva${p.taxa && p.taxa > 0 ? ` (${reaisTaxa(p.taxa)})` : ""}. Depois disso, a data passa para a próxima pessoa.`,
      "Você vai ficar com o dia?",
    ].join("\n\n");
  if (p.livre)
    return [
      p.saudacao,
      `Outra pessoa também pediu o dia ${dia}. Como você pediu primeiro, a preferência é sua.`,
      `Para ficar com a data, é necessário o pagamento da taxa de reserva${p.taxa && p.taxa > 0 ? ` (${reaisTaxa(p.taxa)})` : ""} em até ${PRAZO_HORAS} horas (até ${textoDataHora(fimDoPrazo(agora))}). Depois disso, ela passa para a próxima pessoa.`,
      "Você vai ficar com o dia?",
    ].join("\n\n");
  return [
    p.saudacao,
    `Outra pessoa também está esperando o dia ${dia}. Você continua na frente: se a data ficar livre, aviso você primeiro.`,
    "Ainda tem interesse nessa data?",
  ].join("\n\n");
}

export interface Disputa {
  data: string;
  atende: boolean;
  /** Quem pediu primeiro (a preferência). */
  primeira: string;
  /** Quantas pessoas pediram depois dela. */
  outras: number;
}

/**
 * Datas com mais de uma pessoa em que quem está na frente ainda não foi avisada
 * de que chegou outra (aviso de disputa depois do pedido mais recente). Quem
 * já recebeu a oferta com prazo depois do último pedido também conta como avisada.
 */
export function disputasParaAvisar(
  datas: { data: string; atende: boolean; fila: { clientId: string; pediuEm: string; ofertaEm?: string | null; prazoVencido?: boolean }[] }[],
  avisos: Map<string, string>
): Disputa[] {
  const saida: Disputa[] = [];
  for (const d of datas) {
    const fila = d.fila.filter((p) => !p.prazoVencido);
    if (fila.length < 2) continue;
    const [primeira, ...resto] = fila;
    const ultimoPedido = Math.max(...resto.map((p) => new Date(p.pediuEm).getTime()));
    const aviso = avisos.get(`${primeira.clientId}|${d.data}`);
    if (aviso && new Date(aviso).getTime() >= ultimoPedido) continue;
    if (primeira.ofertaEm && new Date(primeira.ofertaEm).getTime() >= ultimoPedido) continue;
    saida.push({ data: d.data, atende: d.atende, primeira: primeira.clientId, outras: resto.length });
  }
  return saida;
}

// ------------------------------------------------------------
// Etapa 2 (09/12/2026, pedido do dono): o app cobra o dono quando
// (1) uma data pedida está livre e a vez ainda não foi avisada,
// (2) a data pedida está chegando (10 dias, pedido do dono em 15/12/2026) e continua sem vaga e
// (3) a data pedida passou sem vaga (últimos 14 dias).
// Em (2) e (3) a mensagem oferece outras datas; tocar grava a anotação
// "Ofereci outras datas no lugar do dia dd-mm-aaaa" (data com traço, para
// não virar pedido), que tira o aviso daquela pessoa.
// ------------------------------------------------------------

export const DIAS_CHEGANDO = 10;
export const DIAS_PASSOU = 14;

const OUTRAS_DATAS = /^\s*ofereci outras datas/i;

export function anotacaoOutrasDatas(data: string): string {
  return `Ofereci outras datas no lugar do dia ${data.slice(8, 10)}-${data.slice(5, 7)}-${data.slice(0, 4)} (sem vaga).`;
}

/** Cliente e data → quando o dono ofereceu outras datas no lugar dela. */
export function avisosOutrasDatas(anotacoes: Pick<AnotacaoFila, "client_id" | "texto" | "created_at">[]): Map<string, string> {
  const mapa = new Map<string, string>();
  for (const a of anotacoes) {
    if (!OUTRAS_DATAS.test(a.texto)) continue;
    const m = a.texto.match(/(\d{2})-(\d{2})-(\d{4})/);
    if (!m) continue;
    const k = `${a.client_id}|${m[3]}-${m[2]}-${m[1]}`;
    if (!mapa.has(k) || new Date(mapa.get(k)!).getTime() < new Date(a.created_at).getTime()) mapa.set(k, a.created_at);
  }
  return mapa;
}

/** Mensagem que oferece outras datas: a pedida está chegando sem vaga ou já passou. */
export function mensagemOutrasDatas(p: { saudacao: string; data: string; passou: boolean }): string {
  const dia = dmComDia(p.data);
  if (p.passou)
    return [
      p.saudacao,
      `O dia ${dia}, que você tinha pedido, acabou não abrindo vaga. Sinto muito!`,
      "Quer que eu te mande as próximas datas livres? Assim já garantimos a sua.",
    ].join("\n\n");
  return [
    p.saudacao,
    `Sobre o dia ${dia}, que você pediu: ele continua sem vaga, e você segue na lista de espera. Se abrir, aviso você.`,
    "Para não ficar sem atendimento, quer que eu te mande outras datas livres?",
  ].join("\n\n");
}

type PessoaAlerta = { clientId: string; pediuEm: string; ofertaEm?: string | null; prazoVencido?: boolean; naoAvisada?: boolean; outrasDatasEm?: string | null };

export interface AlertasFila<P> {
  /** Data livre e a vez (primeira no prazo) ainda não foi avisada. */
  liberadas: { data: string; pessoa: P }[];
  /** Data em até 10 dias, sem vaga, com gente esperando que ainda não recebeu outras datas. */
  chegando: { data: string; pessoas: P[] }[];
  /** Data que passou sem vaga (últimos 14 dias), com gente que ainda não recebeu outras datas. */
  passaram: { data: string; pessoas: P[] }[];
}

/** Os três avisos da fila. `futuras` são as datas depois de hoje; `passadas`, as de antes. */
export function alertasDaFila<P extends PessoaAlerta>(
  futuras: { data: string; atende: boolean; fila: P[] }[],
  passadas: { data: string; fila: P[] }[],
  hoje: string,
  limiteChegando: string
): AlertasFila<P> {
  const semOutras = (p: P) => !p.outrasDatasEm || p.outrasDatasEm < p.pediuEm;
  const liberadas: AlertasFila<P>["liberadas"] = [];
  const chegando: AlertasFila<P>["chegando"] = [];
  for (const d of futuras) {
    if (d.data <= hoje) continue;
    if (d.atende) {
      const vez = d.fila.find((p) => !p.prazoVencido);
      if (vez && !vez.ofertaEm && !vez.naoAvisada) liberadas.push({ data: d.data, pessoa: vez });
    } else if (d.data <= limiteChegando) {
      const pessoas = d.fila.filter((p) => !p.naoAvisada && semOutras(p));
      if (pessoas.length) chegando.push({ data: d.data, pessoas });
    }
  }
  const passaram = passadas
    .filter((d) => d.data < hoje)
    .map((d) => ({ data: d.data, pessoas: d.fila.filter(semOutras) }))
    .filter((d) => d.pessoas.length > 0);
  return { liberadas, chegando, passaram };
}
