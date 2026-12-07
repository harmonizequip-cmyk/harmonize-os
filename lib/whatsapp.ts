// Regras puras das telas de Conversas do WhatsApp (etapa 1, 07/12/2026).
// A leitura dos webhooks da Telnyx, o telefone e a janela de 24 h ficam em
// lib/whatsapp-telnyx.ts (copiado nas Edge Functions); aqui o que é só da tela.

import { janelaAberta, chaveTelefone, type TipoWa, type StatusWa, type OrigemWa, type DirecaoWa } from "./whatsapp-telnyx";

export {
  janelaAberta,
  chaveTelefone,
  telefoneE164,
  fimDaJanela,
  normalizarEvento,
  JANELA_HORAS,
} from "./whatsapp-telnyx";
export type { TipoWa, StatusWa, OrigemWa, DirecaoWa } from "./whatsapp-telnyx";

export const PASTA_WHATSAPP = "whatsapp";
export const MSG_FALTA_SQL_CONVERSAS = "Falta rodar o SQL das conversas do WhatsApp.";
export const MSG_FORA_DA_JANELA =
  "Fora das 24 h: o WhatsApp só deixa mandar modelo aprovado. Responda pelo celular ou espere ela escrever de novo.";

export interface ConversaWa {
  id: string;
  contato: string;
  telefone: string | null;
  client_id: string | null;
  nome_perfil: string | null;
  ultima_mensagem: string | null;
  ultima_tipo: string | null;
  ultima_direcao: DirecaoWa | null;
  ultima_em: string | null;
  nao_lidas: number;
  janela_ate: string | null;
  arquivada: boolean;
  created_at: string;
  /** Etapa 2 (IA): temperatura da última análise. Ausente antes do SQL da etapa 2. */
  ia_temperatura?: "quente" | "morno" | "frio" | null;
  ia_temperatura_motivo?: string | null;
  ia_analisada_em?: string | null;
  ia_analise?: Record<string, unknown> | null;
}

export interface MensagemWa {
  id: string;
  conversa_id: string;
  direcao: DirecaoWa;
  origem: OrigemWa;
  tipo: TipoWa;
  texto: string | null;
  midia_path: string | null;
  midia_mime: string | null;
  midia_nome: string | null;
  midia_erro: string | null;
  status: StatusWa;
  erro: string | null;
  editada_em: string | null;
  apagada_em: string | null;
  enviada_em: string;
}

export interface ClienteDaConversa {
  id: string;
  name: string;
  display_name: string | null;
  treatment: string | null;
  whatsapp: string | null;
  address: string | null;
}

export type FiltroConversas = "todas" | "nao_lidas" | "sem_cliente" | "arquivadas" | "esperando" | "quentes" | "mornos" | "frios";

const ROTULO_TIPO: Record<TipoWa, string> = {
  texto: "Mensagem",
  imagem: "Foto",
  audio: "Áudio",
  documento: "Documento",
  video: "Vídeo",
  figurinha: "Figurinha",
  localizacao: "Localização",
  modelo: "Modelo",
  outro: "Mensagem",
};

export function rotuloTipo(tipo: string | null | undefined): string {
  return ROTULO_TIPO[(tipo ?? "outro") as TipoWa] ?? "Mensagem";
}

/** Prévia de uma linha: o texto, ou "Foto", "Áudio"... com a legenda. Mesma regra de wa_previa. */
export function previaMensagem(tipo: string | null | undefined, texto: string | null | undefined): string {
  const t = (texto ?? "").trim();
  if (tipo === "texto" && t) return t.slice(0, 300);
  return `${rotuloTipo(tipo)}${t ? `: ${t}` : ""}`.slice(0, 300);
}

/** Telefone para mostrar: +55 (84) 99876-5432; o resto como veio. */
export function formatarTelefone(contato: string | null | undefined): string {
  const d = String(contato ?? "").replace(/\D/g, "");
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) {
    const ddd = d.slice(2, 4);
    const n = d.slice(4);
    return `(${ddd}) ${n.length === 9 ? `${n.slice(0, 5)}-${n.slice(5)}` : `${n.slice(0, 4)}-${n.slice(4)}`}`;
  }
  return contato ?? "";
}

/** Nome da conversa: o da cliente ligada; senão o do perfil do WhatsApp; senão o telefone. */
export function nomeDaConversa(c: Pick<ConversaWa, "nome_perfil" | "contato">, cliente?: Pick<ClienteDaConversa, "name" | "display_name"> | null): string {
  const doCadastro = (cliente?.display_name ?? "").trim() || (cliente?.name ?? "").trim();
  if (doCadastro) return doCadastro;
  if ((c.nome_perfil ?? "").trim()) return c.nome_perfil!.trim();
  return formatarTelefone(c.contato);
}

/** Não lidas primeiro; depois a mais recente. */
export function ordenarConversas<T extends Pick<ConversaWa, "nao_lidas" | "ultima_em" | "created_at">>(lista: T[]): T[] {
  return [...lista].sort((a, b) => {
    const na = a.nao_lidas > 0 ? 1 : 0;
    const nb = b.nao_lidas > 0 ? 1 : 0;
    if (na !== nb) return nb - na;
    const ta = Date.parse(a.ultima_em ?? a.created_at) || 0;
    const tb = Date.parse(b.ultima_em ?? b.created_at) || 0;
    return tb - ta;
  });
}

function semAcento(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Filtro da lista (arquivadas só na aba delas) e busca por nome, telefone ou texto. */
export function filtrarConversas<T extends ConversaWa>(
  lista: T[],
  filtro: FiltroConversas,
  busca: string,
  nomeDe: (c: T) => string
): T[] {
  const q = semAcento(busca.trim());
  const qDig = busca.replace(/\D/g, "");
  return lista.filter((c) => {
    if (filtro === "arquivadas" ? !c.arquivada : c.arquivada) return false;
    if (filtro === "nao_lidas" && c.nao_lidas <= 0) return false;
    if (filtro === "sem_cliente" && c.client_id) return false;
    if (filtro === "esperando" && !esperandoResposta(c)) return false;
    if (filtro === "quentes" && c.ia_temperatura !== "quente") return false;
    if (filtro === "mornos" && c.ia_temperatura !== "morno") return false;
    if (filtro === "frios" && c.ia_temperatura !== "frio") return false;
    if (!q) return true;
    if (semAcento(nomeDe(c)).includes(q)) return true;
    if (c.nome_perfil && semAcento(c.nome_perfil).includes(q)) return true;
    if (qDig.length >= 3 && (c.telefone ?? c.contato).replace(/\D/g, "").includes(qDig)) return true;
    return !!c.ultima_mensagem && semAcento(c.ultima_mensagem).includes(q);
  });
}

export interface Esperando {
  minutos: number;
  /** "sem resposta há 16 min", "há 3 h", "há 2 dias". */
  texto: string;
  /** Âmbar depois de 1 hora, vermelho depois de 24 horas. */
  nivel: "normal" | "ambar" | "vermelho";
}

/**
 * A última mensagem é da pessoa e ninguém respondeu (pelo app ou pelo
 * celular, que chega como eco): há quanto tempo ela espera.
 */
export function esperandoResposta(
  c: Pick<ConversaWa, "ultima_direcao" | "ultima_em">,
  agora: Date = new Date()
): Esperando | null {
  if (c.ultima_direcao !== "entrada" || !c.ultima_em) return null;
  const t = Date.parse(c.ultima_em);
  if (Number.isNaN(t)) return null;
  const minutos = Math.max(0, Math.floor((agora.getTime() - t) / 60000));
  let quanto: string;
  if (minutos < 1) quanto = "agora";
  else if (minutos < 60) quanto = `há ${minutos} min`;
  else if (minutos < 24 * 60) quanto = `há ${Math.floor(minutos / 60)} h`;
  else {
    const dias = Math.floor(minutos / (24 * 60));
    quanto = `há ${dias} ${dias === 1 ? "dia" : "dias"}`;
  }
  return {
    minutos,
    texto: minutos < 1 ? "sem resposta agora" : `sem resposta ${quanto}`,
    nivel: minutos >= 24 * 60 ? "vermelho" : minutos >= 60 ? "ambar" : "normal",
  };
}

/** Dia de Brasília (AAAA-MM-DD) de um instante. */
export function diaBrasilia(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return new Date(t - 3 * 3600 * 1000).toISOString().slice(0, 10);
}

/** Hora de Brasília (HH:MM). */
export function horaBrasilia(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return new Date(t - 3 * 3600 * 1000).toISOString().slice(11, 16);
}

/** Mensagens em ordem e agrupadas por dia de Brasília. */
export function agruparPorDia<T extends Pick<MensagemWa, "enviada_em">>(msgs: T[]): { dia: string; mensagens: T[] }[] {
  const ordenadas = [...msgs].sort((a, b) => (Date.parse(a.enviada_em) || 0) - (Date.parse(b.enviada_em) || 0));
  const grupos: { dia: string; mensagens: T[] }[] = [];
  for (const m of ordenadas) {
    const dia = diaBrasilia(m.enviada_em);
    const ultimo = grupos[grupos.length - 1];
    if (ultimo && ultimo.dia === dia) ultimo.mensagens.push(m);
    else grupos.push({ dia, mensagens: [m] });
  }
  return grupos;
}

const DIAS_SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

/** Rótulo do dia: Hoje, Ontem, o dia da semana (até 6 dias) ou dd/mm/aaaa. */
export function rotuloDia(dia: string, hoje: string): string {
  if (!dia) return "";
  if (dia === hoje) return "Hoje";
  const d = Date.parse(`${dia}T12:00:00Z`);
  const h = Date.parse(`${hoje}T12:00:00Z`);
  const dif = Math.round((h - d) / 86400000);
  if (dif === 1) return "Ontem";
  if (dif > 1 && dif < 7) {
    const nome = DIAS_SEMANA[new Date(d).getUTCDay()];
    return nome.charAt(0).toUpperCase() + nome.slice(1);
  }
  const [a, m, dd] = dia.split("-");
  return `${dd}/${m}/${a}`;
}

/** Hora da lista: hoje = HH:MM; ontem = "Ontem"; antes = dd/mm. */
export function horaNaLista(iso: string | null, hoje: string): string {
  if (!iso) return "";
  const dia = diaBrasilia(iso);
  if (dia === hoje) return horaBrasilia(iso);
  const r = rotuloDia(dia, hoje);
  if (r === "Ontem") return r;
  const [, m, d] = dia.split("-");
  return `${d}/${m}`;
}

/** Quanto falta para a janela fechar ("fecha em 3 h", "fecha em 40 min"); nulo se fechada. */
export function tempoDaJanela(janelaAte: string | null | undefined, agora: Date = new Date()): string | null {
  if (!janelaAberta(janelaAte, agora)) return null;
  const min = Math.floor((Date.parse(janelaAte!) - agora.getTime()) / 60000);
  if (min >= 60) return `fecha em ${Math.floor(min / 60)} h`;
  return `fecha em ${Math.max(1, min)} min`;
}

/** Rótulo curto da situação de uma mensagem mandada. */
export function rotuloStatus(status: StatusWa): string {
  switch (status) {
    case "enviada":
      return "Enviada";
    case "entregue":
      return "Entregue";
    case "lida":
      return "Lida";
    case "falhou":
      return "Não foi entregue";
    default:
      return "";
  }
}

/** Tipo da mídia que o app manda, pelo arquivo escolhido. */
export function tipoDoArquivo(mime: string): "imagem" | "documento" | "audio" {
  if (mime.startsWith("image/")) return "imagem";
  if (mime.startsWith("audio/")) return "audio";
  return "documento";
}

/** A tabela ainda não existe (SQL não rodado). */
export function ehFaltaDeTabelaWa(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205" || error.code === "PGRST202" || error.code === "42883") return true;
  const m = error.message ?? "";
  return /wa_(conversas|mensagens|marcar|ligar|arquivar)/i.test(m) && /(does not exist|could not find|não existe)/i.test(m);
}

/** Mesma pessoa pelo telefone (com ou sem o 9). */
export function mesmoTelefone(a: string | null | undefined, b: string | null | undefined): boolean {
  const ca = chaveTelefone(a);
  return !!ca && ca === chaveTelefone(b);
}
