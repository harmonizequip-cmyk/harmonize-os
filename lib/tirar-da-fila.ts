// Tirar da fila de datas (15/12/2026, pedido do dono): quando a cliente desiste
// de uma data (ou de todas), o dono toca em "Tirar da fila" e o app grava uma
// anotação de desistência. A fila (filaCompleta), o Encaixe (interessesAnotados)
// e os avisos do celular já leem "desistiu ... dd/mm/aaaa" e tiram a pessoa
// daquelas datas. Apagar essa anotação na ficha devolve a posição de antes.

import { datasCitadas, falaDeDesistencia } from "./interesse-anotacoes";
import type { AnotacaoFila, Oferta } from "./fila-datas";
import { periodoDoDia } from "./confirmacao";
import { saudacaoCurta } from "./saudacao";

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

/** Quem tem interesse numa data, para a Agenda (15/12/2026, pedido do dono). */
export interface InteressadoDia {
  clientId: string;
  nome: string;
  posicao: number;
  pediuEm: string;
  origem: string;
  naoAvisada: boolean;
  prazoAte: string | null;
  prazoVencido: boolean;
  /** WhatsApp e saudação para a mensagem simples da data (Agenda). */
  whatsapp: string | null;
  saudacao: string;
}

/**
 * Data → interessadas na ordem da fila. Quem deixou o prazo vencer já vem
 * depois de quem está no prazo (a ordem da fila); a "vez" é a primeira sem prazo vencido.
 */
export function interessadosPorDia(
  datas: {
    data: string;
    fila: {
      clientId: string;
      pediuEm: string;
      origem: string;
      naoAvisada?: boolean;
      prazoAte?: string | null;
      prazoVencido?: boolean;
      cliente: { display_name: string | null; name: string | null; treatment?: string | null; whatsapp?: string | null };
    }[];
  }[]
): Record<string, InteressadoDia[]> {
  const saida: Record<string, InteressadoDia[]> = {};
  for (const d of datas) {
    if (d.fila.length === 0) continue;
    saida[d.data] = d.fila.map((p, i) => ({
      clientId: p.clientId,
      nome: p.cliente.display_name || p.cliente.name || "Sem nome",
      posicao: i + 1,
      pediuEm: p.pediuEm,
      origem: p.origem,
      naoAvisada: !!p.naoAvisada,
      prazoAte: p.prazoAte ?? null,
      prazoVencido: !!p.prazoVencido,
      whatsapp: p.cliente.whatsapp ?? null,
      saudacao: saudacaoCurta({ name: p.cliente.name, treatment: p.cliente.treatment, displayName: p.cliente.display_name }),
    }));
  }
  return saida;
}

/** A vez na data: a primeira da fila com o prazo em dia (ou sem prazo). */
export function vezNaData(lista: InteressadoDia[] | undefined): InteressadoDia | null {
  return lista?.find((p) => !p.prazoVencido) ?? null;
}

const DIAS_SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

/**
 * Resumo das datas que a cliente pediu, para perguntar se ela fica com alguma
 * (pedido do dono, 15/12/2026: "a Nalva escolheu algumas datas, quero perguntar
 * se ela vai ficar com alguma"). Livre e ela é a primeira da fila = "livre para
 * você"; o resto = ainda sem vaga, ela segue na lista de espera. Sempre lembra
 * que só vira reserva com a taxa paga.
 */
export function mensagemConfirmarDatas(opcoes: {
  saudacao: string;
  datas: { data: string; posicao: number; livre: boolean }[];
  taxa?: number | null;
}): string {
  const linhas = [...opcoes.datas]
    .sort((a, b) => a.data.localeCompare(b.data))
    .map((d) => {
      const dt = new Date(`${d.data}T12:00:00Z`);
      const dm = `${d.data.slice(8, 10)}/${d.data.slice(5, 7)}`;
      const estado = d.livre && d.posicao === 1 ? "livre para você ✅" : "ainda sem vaga, você segue na lista de espera";
      return `• ${dm} (${DIAS_SEMANA[dt.getUTCDay()]}): ${estado}`;
    });
  const algumaLivre = opcoes.datas.some((d) => d.livre && d.posicao === 1);
  const valor = opcoes.taxa && opcoes.taxa > 0 ? ` (${opcoes.taxa.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })})` : "";
  const pergunta = algumaLivre
    ? "Vai querer ficar com alguma delas? 😊"
    : "Ainda tem interesse nessas datas? Se quiser, te mando outras opções livres 😊";
  return [
    `${opcoes.saudacao} Você tinha me pedido estas datas:`,
    "",
    ...linhas,
    "",
    pergunta,
    `Lembrando que só vira reserva com o pagamento da taxa de reserva${valor}.`,
  ].join("\n");
}

/**
 * Versão simples (15/12/2026, texto do dono): só as datas e a pergunta, sem
 * situação de cada uma e sem falar da taxa. Diz que recebeu novas solicitações
 * só quando é verdade (alguém mais na fila de alguma das datas).
 */
export function mensagemConfirmarDatasSimples(opcoes: {
  saudacao: string;
  datas: { data: string; total: number }[];
  agora?: Date;
}): string {
  const linhas = [...opcoes.datas]
    .sort((a, b) => a.data.localeCompare(b.data))
    .map((d) => {
      const dt = new Date(`${d.data}T12:00:00Z`);
      return `• ${d.data.slice(8, 10)}/${d.data.slice(5, 7)} (${DIAS_SEMANA[dt.getUTCDay()]})`;
    });
  const periodo = periodoDoDia(opcoes.agora ?? new Date());
  const uma = opcoes.datas.length === 1;
  const outras = opcoes.datas.some((d) => d.total > 1);
  const pedido = uma
    ? "gostaria de saber se você pretende confirmá-la, para que eu possa organizar a agenda e verificar a disponibilidade."
    : "gostaria de saber se você pretende confirmar alguma delas, para que eu possa organizar a agenda e verificar a disponibilidade.";
  const corpo = outras
    ? `Recebi novas solicitações para ${uma ? "essa data" : "algumas dessas datas"} e ${pedido}`
    : `G${pedido.slice(1)}`;
  return [
    `${opcoes.saudacao} ${periodo.charAt(0).toUpperCase()}${periodo.slice(1)}! 😊`,
    "",
    `Passando para retomar ${uma ? "a data que você havia solicitado" : "as datas que você havia solicitado"}:`,
    "",
    ...linhas,
    "",
    corpo,
    "",
    "Fico no aguardo do seu retorno! 😊",
  ].join("\n");
}
