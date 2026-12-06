// Pedidos de data pelo portal (05/12/2026, pedido do dono): a cliente marca as
// datas em que quer alugar, o dono vê se cada uma está livre e responde no
// WhatsApp. Banco: pedidos_data, pedir_datas, cancelar_pedido_data, responder_pedido_data.

import { hiproLivreNoDia, type OcupacaoPorHipro } from "./encaixe";
import { fimDoPrazo, frasePrazo, PRAZO_HORAS } from "./fila-datas";

/** Na tela do portal dá para marcar até 6 meses à frente (o mês atual conta como 0). */
export const MESES_PEDIDO_PORTAL = 6;

export type StatusPedido = "aberto" | "respondido" | "cancelado";
export type RespostaPedido = "disponivel" | "outras_datas" | "sem_vaga";

export interface PedidoData {
  id: string;
  client_id: string;
  datas: string[];
  observacao: string | null;
  status: StatusPedido;
  resposta: RespostaPedido | null;
  created_at: string;
  respondido_em: string | null;
}

export type SituacaoData =
  | { tipo: "livre" }
  | { tipo: "um"; hipro: "hipro_1" | "hipro_2" }
  | { tipo: "ocupado" }
  | { tipo: "bloqueado" }
  | { tipo: "passou" };

/** Como está a data hoje na agenda (os dois HIPROs livres, só um, ocupada, bloqueada ou já passou). */
export function situacaoDaData(dia: string, hoje: string, porHipro: OcupacaoPorHipro): SituacaoData {
  if (dia <= hoje) return { tipo: "passou" };
  if (porHipro.bloqueados.has(dia)) return { tipo: "bloqueado" };
  const h1 = porHipro.hipro_1.has(dia);
  const h2 = porHipro.hipro_2.has(dia);
  if (!h1 && !h2) return { tipo: "livre" };
  const um = hiproLivreNoDia(dia, hoje, porHipro);
  return um ? { tipo: "um", hipro: um } : { tipo: "ocupado" };
}

export function rotuloSituacao(s: SituacaoData): string {
  switch (s.tipo) {
    case "livre":
      return "Os dois HIPROs livres";
    case "um":
      return `Só o ${s.hipro === "hipro_1" ? "HIPRO 1" : "HIPRO 2"} livre`;
    case "ocupado":
      return "Ocupada";
    case "bloqueado":
      return "Agenda bloqueada";
    default:
      return "Já passou";
  }
}

/** Dá para atender: algum HIPRO livre. */
export function dataAtendivel(s: SituacaoData): boolean {
  return s.tipo === "livre" || s.tipo === "um";
}

function dm(iso: string) {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

function listaDatas(datas: string[]): string {
  const t = [...datas].sort().map(dm);
  if (t.length <= 1) return t.join("");
  return `${t.slice(0, -1).join(", ")} e ${t[t.length - 1]}`;
}

/** Resposta "está livre": as datas pedidas que estão livres. */
export function mensagemPedidoLivre(saudacao: string, livres: string[], agora: string = new Date().toISOString()): string {
  const uma = livres.length === 1;
  return `${saudacao} Recebi seu pedido pelo Planejador. ${uma ? `O dia ${listaDatas(livres)} está livre` : `Os dias ${listaDatas(livres)} estão livres`}. ${frasePrazo(agora)} Quer que eu já reserve o HIPRO para você?`;
}

/** Para a cliente, no portal: pedido respondido "está livre" e o prazo de 24 horas (prorrogação feita pelo dono vai pelo WhatsApp). */
export function prazoDoPedidoLivre(p: Pick<PedidoData, "status" | "resposta" | "respondido_em">, agora: string): { ate: string; vencido: boolean } | null {
  if (p.status !== "respondido" || p.resposta !== "disponivel" || !p.respondido_em) return null;
  const ate = fimDoPrazo(p.respondido_em);
  return { ate, vencido: new Date(agora) > new Date(ate) };
}

/** Resposta "não deu": as datas pedidas estão ocupadas; convida para ver outras. */
export function mensagemPedidoOutrasDatas(saudacao: string, pedidas: string[]): string {
  const uma = pedidas.length === 1;
  return `${saudacao} Recebi seu pedido pelo Planejador. ${uma ? `O dia ${listaDatas(pedidas)} já está reservado` : `Os dias ${listaDatas(pedidas)} já estão reservados`}, mas deixei você na lista: se alguém desistir, te aviso primeiro. Posso te mandar as datas livres mais perto dessas?`;
}

/** Resposta "sem vaga" sem oferecer outras (só deixa na espera). */
export function mensagemPedidoSemVaga(saudacao: string, pedidas: string[]): string {
  const uma = pedidas.length === 1;
  return `${saudacao} Recebi seu pedido pelo Planejador. ${uma ? `O dia ${listaDatas(pedidas)} está reservado` : `Os dias ${listaDatas(pedidas)} estão reservados`} no momento. Deixei você na lista de espera: se abrir vaga, te aviso primeiro. Combinado?`;
}

/** Texto do status para a cliente, no portal. */
export function rotuloPedidoParaCliente(p: Pick<PedidoData, "status" | "resposta">): string {
  if (p.status === "cancelado") return "Você cancelou";
  if (p.status === "aberto") return "Interesse enviado (ainda não é reserva): a Harmonize vai responder no WhatsApp";
  return "Respondido no WhatsApp (veja se a data está em Minhas reservas)";
}

/** Pedidos em aberto primeiro (os mais antigos antes, para ninguém esperar), depois os outros do mais novo ao mais antigo. */
export function ordenarPedidos<T extends Pick<PedidoData, "status" | "created_at">>(lista: T[]): T[] {
  const abertos = lista.filter((p) => p.status === "aberto").sort((a, b) => a.created_at.localeCompare(b.created_at));
  const outros = lista.filter((p) => p.status !== "aberto").sort((a, b) => b.created_at.localeCompare(a.created_at));
  return [...abertos, ...outros];
}

/** Reserva da cliente vista no portal (minhas_reservas()). */
export interface MinhaReserva {
  id: string;
  data: string;
  ate: string | null;
  hipro: string;
  hora_inicio: string | null;
  hora_fim: string | null;
  cidade: string | null;
  situacao: "pre_reserva" | "reservado";
  taxa_valor: number | null;
  /** Chave PIX padrão (só na pré-reserva). */
  pix?: { chave: string; titular: string; tipo: string; cidade?: string | null } | null;
  /** Quando ela avisou que pagou (comprovante pelo WhatsApp). */
  comprovante_em?: string | null;
}

/** Lista vinda do banco (qualquer formato): só as linhas com data e situação conhecida. */
export function lerMinhasReservas(bruto: unknown): MinhaReserva[] {
  if (!Array.isArray(bruto)) return [];
  return bruto.filter(
    (r): r is MinhaReserva => !!r && typeof r === "object" && /^\d{4}-\d{2}-\d{2}$/.test(String((r as any).data)) && ["pre_reserva", "reservado"].includes((r as any).situacao)
  );
}

/** Texto da situação para a cliente. */
export function rotuloReserva(r: Pick<MinhaReserva, "situacao" | "taxa_valor">): { titulo: string; detalhe: string } {
  if (r.situacao === "reservado") return { titulo: "Reservado", detalhe: "Sua data está garantida." };
  const valor = r.taxa_valor ? ` de ${reais(Number(r.taxa_valor))}` : "";
  return {
    titulo: "Pré-reserva",
    detalhe: `A data fica garantida quando a taxa de reserva${valor} for paga e confirmada pela Harmonize. Pague em até ${PRAZO_HORAS} horas: sem o pagamento, a data pode passar para a próxima pessoa da fila.`,
  };
}

/** Texto que acompanha o comprovante no WhatsApp. */
export function mensagemComprovanteTaxa(r: Pick<MinhaReserva, "data" | "hipro">): string {
  return `Olá! Segue o comprovante do Pix da taxa de reserva do dia ${r.data.slice(8, 10)}/${r.data.slice(5, 7)} (${r.hipro}).`;
}

/** Valor em reais para a cliente ("R$ 250,00"). */
export function reais(v: number): string {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}
