// Imagem "RESERVA CONFIRMADA" (pedido do dono, etapa 2 da lista de espera):
// quando a taxa de reserva é paga (ou isentada), o dono manda à cliente a
// imagem dizendo que a data está garantida. Regras puras (testadas); o desenho
// fica em lib/reserva-confirmada-image.ts e a tela em
// components/ReservaConfirmadaHost.tsx.

import { textoHorario } from "./horario";
import { lerLocal, textoLocal } from "./enderecos-cliente";

export interface EventoParaConfirmar {
  event_type?: string | null;
  status?: string | null;
  rental_id?: string | null;
  confirmed?: boolean | null;
  taxa_status?: string | null;
  is_mentoria?: boolean | null;
}

/** Mesma regra do portal (minhas_reservas): locação criada, confirmada, ou taxa paga ou isenta. */
export function ehReservaConfirmada(e: EventoParaConfirmar): boolean {
  if (e.event_type !== "hipro_1" && e.event_type !== "hipro_2") return false;
  if (e.is_mentoria) return false;
  if (e.status === "cancelada") return false;
  return !!e.rental_id || !!e.confirmed || e.status === "confirmada" || e.taxa_status === "paga" || e.taxa_status === "nao_aplica";
}

const DIAS = ["Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado"];

function partes(iso: string): [number, number, number] {
  const [a, m, d] = iso.slice(0, 10).split("-").map(Number);
  return [a, m, d];
}

export function diaDaSemana(iso: string): string {
  const [a, m, d] = partes(iso);
  return DIAS[new Date(Date.UTC(a, m - 1, d, 12)).getUTCDay()];
}

function dataBr(iso: string): string {
  const [a, m, d] = partes(iso);
  return `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${a}`;
}

export interface DadosReservaConfirmada {
  cliente: string;
  /** "20/12/2026" ou "20/12/2026 a 22/12/2026". */
  data: string;
  /** "Sábado" ou "Sábado a Segunda-feira". */
  diaSemana: string;
  horario: string | null;
  local: string | null;
  /** "Paga" ou "Isenta"; null quando a reserva foi confirmada sem passar pela taxa. */
  taxa: string | null;
}

export function dadosReservaConfirmada(p: {
  cliente: string | null | undefined;
  dateStart: string;
  dateEnd?: string | null;
  timeStart?: string | null;
  timeEnd?: string | null;
  localAtendimento?: unknown;
  cidade?: string | null;
  uf?: string | null;
  taxaStatus?: string | null;
}): DadosReservaConfirmada {
  const varios = !!p.dateEnd && p.dateEnd.slice(0, 10) > p.dateStart.slice(0, 10);
  const local = lerLocal(p.localAtendimento) ?? lerLocal({ cidade: p.cidade, uf: p.uf });
  return {
    cliente: (p.cliente ?? "").trim() || "Cliente",
    data: varios ? `${dataBr(p.dateStart)} a ${dataBr(p.dateEnd!)}` : dataBr(p.dateStart),
    diaSemana: varios ? `${diaDaSemana(p.dateStart)} a ${diaDaSemana(p.dateEnd!)}` : diaDaSemana(p.dateStart),
    horario: textoHorario(p.timeStart, p.timeEnd),
    local: local ? textoLocal(local) || null : null,
    taxa: p.taxaStatus === "paga" ? "Paga" : p.taxaStatus === "nao_aplica" ? "Isenta" : null,
  };
}

/** Texto que vai junto da imagem no WhatsApp. */
export function mensagemReservaConfirmada(p: { saudacao: string; dados: DadosReservaConfirmada }): string {
  const d = p.dados;
  const quando = `${d.diaSemana.toLowerCase()}, ${d.data}${d.horario ? `, ${d.horario}` : ""}`;
  const linhas = [
    p.saudacao,
    "",
    `Sua reserva do HIPRO está *confirmada* para ${quando}${d.local ? `, em ${d.local}` : ""}. A data está garantida para você!`,
  ];
  if (d.taxa === "Paga") linhas.push("", "Recebemos a sua taxa de reserva, obrigado.");
  linhas.push("", "Qualquer mudança, me avise por aqui. Até lá!");
  return linhas.join("\n");
}
