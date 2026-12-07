// Função "whatsapp-enviar" (Supabase Edge Function, COM login: verify_jwt = true).
// Manda uma mensagem pelo WhatsApp da Harmonize (Telnyx, POST /messages/whatsapp)
// a partir da tela /conversas/<id>. Conversas do WhatsApp, etapa 1 (07/12/2026).
//
//   POST { conversa_id, texto?, midia_path?, midia_mime?, midia_nome? }
//     -> { ok: true, id } ou { erro, codigo? }
//
// - Quem pode: login com o módulo clientes que não é só de visualização nem
//   cliente (wa_preparar_envio confere com o login de quem chama).
// - Texto livre só dentro da janela de 24 h desde a última mensagem da pessoa;
//   fora dela responde 409 com codigo "fora_da_janela" (só modelo aprovado,
//   que a etapa 1 não manda).
// - Foto, áudio ou documento: o arquivo já está na pasta "whatsapp" do
//   Storage (enviadas/...); vai para a Telnyx por um link assinado de 1 hora.
// - Segredos: TELNYX_API_KEY e TELNYX_NUMERO (+E.164 do WhatsApp da Harmonize).
// - Grava a mensagem (origem app) por wa_registrar_envio, com o login de quem mandou.
import { createClient } from "npm:@supabase/supabase-js@2";
import { corpoEnvio } from "./telnyx.ts";

const SITE = "https://harmonize-os.vercel.app";
const CORS = {
  "Access-Control-Allow-Origin": SITE,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const API = "https://api.telnyx.com/v2";
const MSG_FORA_DA_JANELA =
  "Fora das 24 h: o WhatsApp só deixa mandar modelo aprovado. Responda pelo celular ou espere ela escrever de novo.";

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

function tipoDoMime(mime: string): "imagem" | "documento" | "audio" {
  if (mime.startsWith("image/")) return "imagem";
  if (mime.startsWith("audio/")) return "audio";
  return "documento";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ erro: "Use POST." }, 405);

  const auth = req.headers.get("Authorization") ?? "";
  const usuario = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  });
  const { data: quem } = await usuario.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
  if (!quem?.user) return json({ erro: "Entre de novo no app." }, 401);

  let corpo: { conversa_id?: string; texto?: string; midia_path?: string; midia_mime?: string; midia_nome?: string };
  try {
    corpo = await req.json();
  } catch {
    return json({ erro: "Pedido inválido." }, 400);
  }
  const conversa = String(corpo.conversa_id ?? "");
  const texto = String(corpo.texto ?? "").trim();
  const path = corpo.midia_path ? String(corpo.midia_path) : null;
  const mime = corpo.midia_mime ? String(corpo.midia_mime).slice(0, 120) : "application/octet-stream";
  const nome = corpo.midia_nome ? String(corpo.midia_nome).slice(0, 200) : null;
  if (!/^[0-9a-f-]{36}$/i.test(conversa)) return json({ erro: "Conversa inválida." }, 400);
  if (!texto && !path) return json({ erro: "Escreva a mensagem." }, 400);
  if (texto.length > 4096) return json({ erro: "Mensagem muito longa (até 4.096 caracteres)." }, 400);
  if (path && !/^enviadas\/[A-Za-z0-9/_.-]{1,200}$/.test(path)) return json({ erro: "Arquivo inválido." }, 400);

  const chave = Deno.env.get("TELNYX_API_KEY");
  const numero = Deno.env.get("TELNYX_NUMERO");
  if (!chave || !numero) return json({ erro: "O WhatsApp da Harmonize ainda não foi ligado ao app.", codigo: "sem_numero" }, 503);

  // Permissão e janela, com o login de quem manda.
  const { data: prep, error: errPrep } = await usuario.rpc("wa_preparar_envio", { p_conversa: conversa });
  if (errPrep) {
    const m = errPrep.message ?? "";
    if (/wa_preparar_envio/.test(m)) return json({ erro: "Falta rodar o SQL das conversas do WhatsApp." }, 503);
    return json({ erro: m || "Sem permissão." }, 403);
  }
  const p = prep as { contato: string; aberta: boolean };
  if (!p?.aberta) return json({ erro: MSG_FORA_DA_JANELA, codigo: "fora_da_janela" }, 409);

  const tipo = path ? tipoDoMime(mime) : "texto";
  let link: string | null = null;
  if (path) {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false },
    });
    const { data: assinado, error } = await admin.storage.from("whatsapp").createSignedUrl(path, 3600);
    if (error || !assinado?.signedUrl) return json({ erro: "Não achei o arquivo para mandar. Escolha de novo." }, 400);
    link = assinado.signedUrl;
  }

  let r: Response;
  try {
    r = await fetch(`${API}/messages/whatsapp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${chave}`, "Content-Type": "application/json" },
      body: JSON.stringify(corpoEnvio({ de: numero, para: p.contato, tipo, texto: texto || null, link, nomeArquivo: nome })),
    });
  } catch {
    return json({ erro: "Não consegui falar com a Telnyx. Tente de novo." }, 502);
  }
  const resp = await r.json().catch(() => null);
  if (!r.ok) {
    const e = Array.isArray(resp?.errors) ? resp.errors[0] : null;
    const detalhe = [e?.title, e?.detail].filter(Boolean).join(": ");
    console.error("telnyx", r.status, JSON.stringify(resp));
    return json({ erro: `A Telnyx recusou a mensagem${detalhe ? ` (${detalhe})` : ""}.` }, 502);
  }
  const telnyxId = String(resp?.data?.id ?? "");
  if (!telnyxId) return json({ erro: "A Telnyx não devolveu o número da mensagem." }, 502);

  const { data: id, error: errGrava } = await usuario.rpc("wa_registrar_envio", {
    p_conversa: conversa,
    p_telnyx_id: telnyxId,
    p_tipo: tipo,
    p_texto: texto || null,
    p_midia_path: path,
    p_midia_mime: path ? mime : null,
    p_midia_nome: nome,
  });
  if (errGrava) {
    console.error("gravar envio", errGrava.message);
    return json({ ok: true, id: null, aviso: "A mensagem foi, mas não consegui guardar aqui." });
  }
  return json({ ok: true, id });
});
