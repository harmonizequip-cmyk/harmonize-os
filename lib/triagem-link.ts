// Triagem e termo pelo link (pedido do dono, 29/11/2026): antes do
// procedimento o paciente recebe /triagem/<token> pelo WhatsApp, responde a
// triagem, lê o termo e assina com o dedo. Regras puras aqui (testadas em
// triagem-link.test.ts); a página pública fica em app/triagem/[token] e fala
// com a Edge Function "triagem-paciente".

import { lerTriagem, type TriagemRegistro } from "./triagem-hipro";
import { primeiroNomePaciente } from "./orientacoes-pos";

/** Linha de triagens_link como a tela lê. */
export interface LinkTriagem {
  id: string;
  token: string;
  planejamento_id: string;
  sessao: number;
  created_at: string;
  expira_em: string;
  respondida_em: string | null;
  nome: string | null;
  triagem: unknown;
  imagem: string | null;
}

export type EstadoLink =
  | { tipo: "nenhum" }
  | { tipo: "aguardando"; link: LinkTriagem }
  | { tipo: "vencido"; link: LinkTriagem }
  | { tipo: "respondido"; link: LinkTriagem; registro: TriagemRegistro | null };

/** Situação do link de uma sessão: o respondido mais recente manda; senão o aberto mais novo. */
export function estadoDoLink(lista: LinkTriagem[], planejamentoId: string, sessao: number, agora: Date = new Date()): EstadoLink {
  const daSessao = lista
    .filter((l) => l.planejamento_id === planejamentoId && l.sessao === sessao)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const respondido = daSessao.find((l) => l.respondida_em);
  if (respondido) return { tipo: "respondido", link: respondido, registro: lerTriagem({ triagem: respondido.triagem }) };
  const aberto = daSessao[0];
  if (!aberto) return { tipo: "nenhum" };
  return new Date(aberto.expira_em).getTime() > agora.getTime() ? { tipo: "aguardando", link: aberto } : { tipo: "vencido", link: aberto };
}

export function enderecoTriagem(origem: string, token: string): string {
  return `${origem.replace(/\/$/, "")}/triagem/${token}`;
}

/** Mensagem do WhatsApp com o link (o paciente, não a cliente). */
export function mensagemLinkTriagem(paciente: string, link: string, clinica?: string | null): string {
  const nome = primeiroNomePaciente(paciente);
  const onde = clinica?.trim() ? ` na ${clinica.trim()}` : "";
  return [
    `Olá${nome ? `, ${nome}` : ""}! Antes do seu procedimento com o HIPRO${onde}, preciso que você responda uma triagem rápida de saúde e leia o termo de consentimento.`,
    "Leva uns 3 minutos e você assina com o dedo, no próprio celular:",
    link,
    "Qualquer dúvida, é só me chamar por aqui.",
  ].join("\n\n");
}

/** Mensagem que vai junto do PDF da ficha (paciente ou cliente). */
export function mensagemFichaPlanejamento(para: "paciente" | "cliente", paciente: string, sessao: number, sessoesTotal: number, nomeCliente?: string | null): string {
  const s = sessoesTotal > 1 ? ` da Sessão ${sessao}` : "";
  if (para === "paciente") {
    const nome = primeiroNomePaciente(paciente);
    return `Olá${nome ? `, ${nome}` : ""}! Segue a ficha${s} do seu planejamento com o HIPRO: as áreas e os disparos de cada uma. Guarde para o seu controle.`;
  }
  const cli = primeiroNomePaciente(nomeCliente ?? "");
  return `Olá${cli ? `, ${cli}` : ""}! Segue a ficha${s} do planejamento de ${paciente.trim() || "seu paciente"} com o HIPRO, com as áreas e os disparos.`;
}
