// Regras puras do WhatsApp pela Telnyx (conversas, etapa 1, 07/12/2026).
// ESTE ARQUIVO TEM CÓPIAS IDÊNTICAS em supabase/functions/whatsapp-webhook/telnyx.ts
// e supabase/functions/whatsapp-enviar/telnyx.ts (o teste confere). Mudou aqui,
// copie para lá e publique as funções de novo. Sem import: roda no Node e no Deno.
//
// O que vem da especificação da Telnyx (OpenAPI v2) e o que é dedução:
// - Documentado: envelope { data: { event_type, id, occurred_at, payload } };
//   message.received (payload.direction "inbound", payload.type "WHATSAPP",
//   payload.from.phone_number, payload.to em E.164, payload.body no formato do
//   WhatsApp com from, from_user_id, id, foreign_id (wamid), timestamp, type,
//   text.body, edit, revoke); message.echo (payload.origin
//   "whatsapp_business_app", payload.to = a pessoa, payload.body igual);
//   message.sent / message.finalized / message.read (payload.id e
//   payload.to[].status: queued, sending, sent, delivered, read, expired,
//   sending_failed, delivery_failed, delivery_unconfirmed; payload.errors);
//   whatsapp.account.update (payload.event, ex.: ACCOUNT_OFFBOARDED);
//   payload.media[] (url, content_type, size) do envelope de mensagens;
//   assinatura Ed25519 (base64) de "timestamp|corpo" nos cabeçalhos
//   telnyx-timestamp e telnyx-signature-ed25519.
// - Deduzido (a especificação não detalha o corpo do WhatsApp recebido com
//   mídia): body.image/audio/video/document/sticker no formato da Meta (id,
//   mime_type, caption, filename, voice) com link/url opcional; nome do perfil
//   em body.contacts[0].profile.name ou body.profile.name; localização em
//   body.location; resposta de botão em body.button/interactive. A leitura é
//   defensiva: o que não vier certo vira "outro" sem perder o texto.

export type DirecaoWa = "entrada" | "saida";
export type OrigemWa = "cliente" | "app" | "celular" | "historico";
export type TipoWa = "texto" | "imagem" | "audio" | "documento" | "video" | "figurinha" | "localizacao" | "modelo" | "outro";
export type StatusWa = "recebida" | "enviada" | "entregue" | "lida" | "falhou";

export interface MidiaRecebida {
  url: string | null;
  id: string | null;
  mime: string | null;
  nome: string | null;
  tamanho: number | null;
}

export interface MensagemNormalizada {
  evento: "mensagem";
  direcao: DirecaoWa;
  origem: OrigemWa;
  telnyxId: string | null;
  wamid: string | null;
  /** Para onde responder: +E.164 ou o identificador do WhatsApp (BSUID). */
  contato: string;
  /** Só dígitos; nulo quando a pessoa esconde o número. */
  telefone: string | null;
  nomePerfil: string | null;
  tipo: TipoWa;
  texto: string | null;
  midia: MidiaRecebida | null;
  enviadaEm: string;
}

export type EventoNormalizado =
  | MensagemNormalizada
  | { evento: "status"; telnyxId: string; status: Exclude<StatusWa, "recebida">; erro: string | null }
  | { evento: "edicao"; original: string; texto: string | null }
  | { evento: "apagada"; original: string }
  | { evento: "conta"; acao: string; waba: string | null }
  | { evento: "ignorado"; motivo: string };

export const JANELA_HORAS = 24;
/** Diferença máxima entre o carimbo do webhook e agora (contra reenvio de evento velho). */
export const TOLERANCIA_ASSINATURA_S = 300;
/** Acima disto a mídia não é baixada (a pasta whatsapp aceita até 20 MB). */
export const MIDIA_MAX_BYTES = 20 * 1024 * 1024;

type Obj = Record<string, unknown>;
const ehObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const texto = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);

/** Só os dígitos. */
export function soDigitos(t: string | null | undefined): string {
  return String(t ?? "").replace(/\D/g, "");
}

/**
 * Chave para achar a cliente pelo telefone. Brasil: DDD + 8 últimos dígitos
 * (o WhatsApp às vezes manda o celular sem o 9). Fora do Brasil: os dígitos.
 * Mesma regra de wa_chave_telefone no banco.
 */
export function chaveTelefone(t: string | null | undefined): string | null {
  let d = soDigitos(t);
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) d = d.slice(2);
  if (d.length === 10 || d.length === 11) return d.slice(0, 2) + d.slice(-8);
  if (d.length < 8) return null;
  return d;
}

/** Telefone em +E.164 (número do Brasil sem 55 ganha o 55). Nulo se não parece telefone. */
export function telefoneE164(t: string | null | undefined): string | null {
  const d = soDigitos(t);
  if (d.length === 10 || d.length === 11) return `+55${d}`;
  if (d.length >= 8 && d.length <= 15) return `+${d}`;
  return null;
}

/** Fim da janela de 24 h a partir da última mensagem da pessoa. */
export function fimDaJanela(ultimaEntrada: string | null | undefined): string | null {
  if (!ultimaEntrada) return null;
  const t = Date.parse(ultimaEntrada);
  if (Number.isNaN(t)) return null;
  return new Date(t + JANELA_HORAS * 3600 * 1000).toISOString();
}

/** A janela de 24 h está aberta (dá para mandar texto livre)? */
export function janelaAberta(janelaAte: string | null | undefined, agora: Date = new Date()): boolean {
  if (!janelaAte) return false;
  const t = Date.parse(janelaAte);
  return !Number.isNaN(t) && t > agora.getTime();
}

/** O link é da Telnyx (só para esses mandamos a chave da API ao baixar)? */
export function ehUrlTelnyx(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "telnyx.com" || u.hostname.endsWith(".telnyx.com"));
  } catch {
    return false;
  }
}

const EXTENSOES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/amr": "amr",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};

/** Extensão do arquivo pelo tipo (audio/ogg; codecs=opus vira ogg). */
export function extensaoDoMime(mime: string | null | undefined, nome?: string | null): string {
  const base = String(mime ?? "").split(";")[0].trim().toLowerCase();
  if (EXTENSOES[base]) return EXTENSOES[base];
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(nome ?? ""));
  if (m) return m[1].toLowerCase();
  return "bin";
}

function base64ParaBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64.trim());
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Confere a assinatura Ed25519 do webhook: a Telnyx assina "timestamp|corpo"
 * (corpo exatamente como chegou) e manda em base64. A chave pública (base64,
 * 32 bytes) vem do portal da Telnyx. Recusa carimbo com mais de 5 minutos.
 */
export async function verificarAssinatura(opcoes: {
  corpo: string;
  timestamp: string | null;
  assinatura: string | null;
  chavePublica: string;
  agoraMs?: number;
  toleranciaS?: number;
}): Promise<{ ok: true } | { ok: false; motivo: string }> {
  const { corpo, timestamp, assinatura, chavePublica } = opcoes;
  if (!timestamp || !assinatura) return { ok: false, motivo: "sem assinatura" };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return { ok: false, motivo: "carimbo inválido" };
  const agora = (opcoes.agoraMs ?? Date.now()) / 1000;
  if (Math.abs(agora - ts) > (opcoes.toleranciaS ?? TOLERANCIA_ASSINATURA_S)) return { ok: false, motivo: "carimbo vencido" };
  try {
    const chave = await crypto.subtle.importKey("raw", base64ParaBytes(chavePublica), { name: "Ed25519" }, false, ["verify"]);
    const ok = await crypto.subtle.verify(
      { name: "Ed25519" },
      chave,
      base64ParaBytes(assinatura),
      new TextEncoder().encode(`${timestamp}|${corpo}`)
    );
    return ok ? { ok: true } : { ok: false, motivo: "assinatura não confere" };
  } catch {
    return { ok: false, motivo: "assinatura ilegível" };
  }
}

const TIPOS: Record<string, TipoWa> = {
  text: "texto",
  image: "imagem",
  audio: "audio",
  voice: "audio",
  ptt: "audio",
  document: "documento",
  video: "video",
  sticker: "figurinha",
  location: "localizacao",
  template: "modelo",
};

function dataDoTimestamp(ts: unknown): string | null {
  const s = texto(ts);
  if (!s) return null;
  if (/^\d{9,11}$/.test(s)) return new Date(Number(s) * 1000).toISOString();
  if (/^\d{12,14}$/.test(s)) return new Date(Number(s)).toISOString();
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function textoDoCorpo(body: Obj, tipoBruto: string): string | null {
  const t = body.text;
  if (typeof t === "string") return texto(t);
  if (ehObj(t) && texto(t.body)) return texto(t.body);
  const conteudo = body[tipoBruto];
  if (ehObj(conteudo) && texto(conteudo.caption)) return texto(conteudo.caption);
  if (tipoBruto === "location" && ehObj(body.location)) {
    const l = body.location;
    const partes = [texto(l.name), texto(l.address)].filter(Boolean);
    const lat = texto(l.latitude);
    const lon = texto(l.longitude);
    if (lat && lon) partes.push(`${lat}, ${lon}`);
    return partes.length ? partes.join(" · ") : null;
  }
  if (ehObj(body.button) && texto(body.button.text)) return texto(body.button.text);
  if (ehObj(body.interactive)) {
    const i = body.interactive;
    const r = ehObj(i.button_reply) ? i.button_reply : ehObj(i.list_reply) ? i.list_reply : null;
    if (r && texto(r.title)) return texto(r.title);
  }
  if (tipoBruto === "reaction" && ehObj(body.reaction) && texto(body.reaction.emoji)) return `Reagiu com ${texto(body.reaction.emoji)}`;
  if (ehObj(body.contacts) || Array.isArray(body.contacts)) {
    const c = Array.isArray(body.contacts) ? body.contacts[0] : body.contacts;
    if (tipoBruto === "contacts" && ehObj(c) && ehObj(c.name) && texto(c.name.formatted_name)) return `Contato: ${texto(c.name.formatted_name)}`;
  }
  return null;
}

function midiaDoCorpo(payload: Obj, body: Obj, tipoBruto: string): MidiaRecebida | null {
  const conteudo = ehObj(body[tipoBruto]) ? (body[tipoBruto] as Obj) : null;
  const lista = Array.isArray(payload.media) ? payload.media.filter(ehObj) : [];
  const primeira = lista[0] ?? null;
  const url = texto(primeira?.url) ?? texto(conteudo?.url) ?? texto(conteudo?.link);
  const id = texto(conteudo?.id);
  if (!url && !id) return null;
  const tam = Number(primeira?.size ?? conteudo?.file_size ?? NaN);
  return {
    url,
    id,
    mime: texto(conteudo?.mime_type) ?? texto(primeira?.content_type),
    nome: texto(conteudo?.filename),
    tamanho: Number.isFinite(tam) && tam >= 0 ? Math.round(tam) : null,
  };
}

function nomeDoPerfil(payload: Obj, body: Obj): string | null {
  if (Array.isArray(body.contacts) && ehObj(body.contacts[0])) {
    const c = body.contacts[0];
    if (ehObj(c.profile) && texto(c.profile.name)) return texto(c.profile.name);
  }
  if (ehObj(body.profile) && texto(body.profile.name)) return texto(body.profile.name);
  if (ehObj(payload.from) && texto(payload.from.name)) return texto(payload.from.name);
  return texto(body.profile_name) ?? texto(body.from_name);
}

const STATUS: Record<string, Exclude<StatusWa, "recebida">> = {
  queued: "enviada",
  sending: "enviada",
  sent: "enviada",
  delivery_unconfirmed: "enviada",
  webhook_delivered: "enviada",
  delivered: "entregue",
  read: "lida",
  expired: "falhou",
  sending_failed: "falhou",
  delivery_failed: "falhou",
};

function erroDoPayload(payload: Obj): string | null {
  const erros = Array.isArray(payload.errors) ? payload.errors.filter(ehObj) : [];
  if (!erros.length) return null;
  const e = erros[0];
  return [texto(e.code), texto(e.title), texto(e.detail)].filter(Boolean).join(" · ").slice(0, 500) || null;
}

/** Lê o webhook da Telnyx e devolve o que fazer, num formato só. */
export function normalizarEvento(json: unknown): EventoNormalizado {
  const data = ehObj(json) && ehObj(json.data) ? json.data : null;
  if (!data) return { evento: "ignorado", motivo: "sem data" };
  const tipoEvento = texto(data.event_type) ?? "";
  const payload = ehObj(data.payload) ? data.payload : null;
  if (!payload) return { evento: "ignorado", motivo: "sem payload" };

  if (tipoEvento === "whatsapp.account.update") {
    return { evento: "conta", acao: texto(payload.event) ?? "desconhecido", waba: texto(payload.waba_id) };
  }

  if (tipoEvento === "message.sent" || tipoEvento === "message.finalized" || tipoEvento === "message.read") {
    const id = texto(payload.id);
    if (!id) return { evento: "ignorado", motivo: "status sem id" };
    if (payload.type && payload.type !== "WHATSAPP") return { evento: "ignorado", motivo: "não é WhatsApp" };
    const para = Array.isArray(payload.to) ? payload.to.filter(ehObj)[0] : null;
    const bruto = tipoEvento === "message.read" ? "read" : texto(para?.status) ?? (tipoEvento === "message.sent" ? "sent" : null);
    const status = bruto ? STATUS[bruto] : undefined;
    if (!status) return { evento: "ignorado", motivo: `status ${bruto ?? "vazio"}` };
    return { evento: "status", telnyxId: id, status, erro: status === "falhou" ? erroDoPayload(payload) ?? "Não foi entregue." : null };
  }

  const ehEco = tipoEvento === "message.echo";
  if (tipoEvento !== "message.received" && !ehEco) return { evento: "ignorado", motivo: `evento ${tipoEvento || "vazio"}` };
  if (payload.type && payload.type !== "WHATSAPP") return { evento: "ignorado", motivo: "não é WhatsApp" };
  const body = ehObj(payload.body) ? payload.body : {};
  const tipoBruto = (texto(body.type) ?? (texto(payload.text) ? "text" : "")).toLowerCase();

  if (tipoBruto === "edit" && ehObj(body.edit)) {
    const original = texto(body.edit.original_message_id);
    if (!original) return { evento: "ignorado", motivo: "edição sem original" };
    const m = ehObj(body.edit.message) ? body.edit.message : {};
    return { evento: "edicao", original, texto: textoDoCorpo(m, texto(m.type) ?? "text") };
  }
  if (tipoBruto === "revoke" && ehObj(body.revoke)) {
    const original = texto(body.revoke.original_message_id);
    if (!original) return { evento: "ignorado", motivo: "apagada sem original" };
    return { evento: "apagada", original };
  }

  // Quem é a pessoa: na recebida, quem mandou; no eco, para quem o dono mandou.
  const de = ehObj(payload.from) ? texto(payload.from.phone_number) : texto(payload.from);
  const para = typeof payload.to === "string" ? texto(payload.to) : Array.isArray(payload.to) && ehObj(payload.to[0]) ? texto(payload.to[0].phone_number) : null;
  const pessoa = ehEco ? para ?? texto(body.to) ?? texto(body.from) : texto(body.from) ?? de;
  const bsuid = ehEco ? null : texto(body.from_user_id);
  const contato = pessoa ? telefoneE164(pessoa) ?? pessoa : bsuid;
  if (!contato) return { evento: "ignorado", motivo: "sem contato" };
  const telefone = pessoa && telefoneE164(pessoa) ? soDigitos(telefoneE164(pessoa)) : null;

  const tipo: TipoWa = TIPOS[tipoBruto] ?? (texto(payload.text) && !tipoBruto ? "texto" : "outro");
  const textoMsg = textoDoCorpo(body, tipoBruto) ?? texto(payload.text);
  const midia = ["imagem", "audio", "documento", "video", "figurinha"].includes(tipo) ? midiaDoCorpo(payload, body, tipoBruto) : null;

  return {
    evento: "mensagem",
    direcao: ehEco ? "saida" : "entrada",
    origem: ehEco ? "celular" : "cliente",
    telnyxId: texto(payload.id) ?? texto(body.id),
    wamid: texto(body.foreign_id),
    contato,
    telefone,
    nomePerfil: ehEco ? null : nomeDoPerfil(payload, body),
    tipo,
    texto: textoMsg ? textoMsg.slice(0, 8000) : null,
    midia,
    enviadaEm: dataDoTimestamp(body.timestamp) ?? dataDoTimestamp(payload.received_at) ?? dataDoTimestamp(data.occurred_at) ?? new Date().toISOString(),
  };
}

/** Caminho da mídia recebida na pasta whatsapp do Storage. */
export function caminhoMidiaRecebida(conversaId: string, mensagemId: string, mime: string | null, nome: string | null): string {
  return `recebidas/${conversaId}/${mensagemId}.${extensaoDoMime(mime, nome)}`;
}

/** Corpo do POST /messages/whatsapp. Mídia vai por link (URL assinada do Storage). */
export function corpoEnvio(opcoes: {
  de: string;
  para: string;
  tipo: "texto" | "imagem" | "documento" | "audio";
  texto?: string | null;
  link?: string | null;
  nomeArquivo?: string | null;
}): Record<string, unknown> {
  const { de, para, tipo } = opcoes;
  let whatsapp_message: Record<string, unknown>;
  if (tipo === "texto") {
    whatsapp_message = { type: "text", text: { body: String(opcoes.texto ?? ""), preview_url: true } };
  } else {
    const chave = tipo === "imagem" ? "image" : tipo === "documento" ? "document" : "audio";
    const conteudo: Record<string, unknown> = { link: opcoes.link };
    if (opcoes.texto && tipo !== "audio") conteudo.caption = opcoes.texto;
    if (opcoes.nomeArquivo && tipo === "documento") conteudo.filename = opcoes.nomeArquivo;
    whatsapp_message = { type: chave, [chave]: conteudo };
  }
  return { from: de, to: para, type: "WHATSAPP", whatsapp_message };
}
