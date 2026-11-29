// Função "triagem-paciente" (Supabase Edge Function, sem login): a página
// /triagem/<token>, que o paciente abre pelo link do WhatsApp para responder a
// triagem de contraindicações, ler o termo e assinar com o dedo ANTES do
// procedimento (pedido do dono, 29/11/2026).
//
//   GET  ?token=...                                   -> o link vale? + paciente, sessão, clínica
//   POST { token, nome, triagem: {...}, imagem: "data:image/png;base64,...", nascimento?, whatsapp? }
//        -> sobe a assinatura para a pasta "assinaturas" (t/<planejamento>/<link>.png)
//           e grava a resposta (triagem_link_receber, uso único)
//
// O token (triagens_link, 7 dias, uso único) é a única chave. Avisa o dono no celular.
// Roda como service_role; a chave dos avisos vem de alertas_segredos().
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const VAPID_PUBLIC = "BHKPTBT935k49O-6dnrhtF9lwBDNnKU5k45Jl20NiHFa5oxrJESXamLGBIQI6oWH3mjr8Ah2uekyQXUg2-d3UNA";
const SITE = "https://harmonize-os.vercel.app";
const CORS = {
  "Access-Control-Allow-Origin": SITE,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const MAX_IMAGEM = 500 * 1024;

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

const MOTIVOS: Record<string, string> = {
  invalido: "Este link não é válido. Peça um novo à clínica.",
  respondida: "Esta triagem já foi respondida. Obrigado!",
  vencido: "Este link venceu. Peça um novo à clínica.",
};

async function avisar(nome: string, planejamentoId: string, sessao: number, situacao: string) {
  const { data: seg } = await admin.rpc("alertas_segredos").single();
  if (!(seg as any)?.vapid_private) return;
  webpush.setVapidDetails(SITE, VAPID_PUBLIC, (seg as any).vapid_private);
  const { data: inscricoes } = await admin.from("push_inscricoes").select("id, endpoint, p256dh, auth");
  const url = `/planejador/${planejamentoId}`;
  const alerta = situacao === "absoluta" ? " Atenção: marcou contraindicação absoluta." : situacao === "relativa" ? " Marcou contraindicação relativa." : "";
  const aviso = {
    title: `✍️ ${nome} assinou a triagem e o termo`,
    body: `Sessão ${sessao}, pelo link.${alerta} Toque para ver o planejamento.`,
    url,
    tag: `triagem-link-${planejamentoId}-${sessao}`,
    actions: [{ action: "ver", title: "Ver planejamento", url }],
  };
  try {
    await admin.from("notificacoes").insert({ tipo: "triagem", titulo: aviso.title, texto: aviso.body, url });
  } catch (e) {
    console.error("historico", (e as Error).message);
  }
  for (const i of inscricoes ?? []) {
    try {
      await webpush.sendNotification({ endpoint: i.endpoint, keys: { p256dh: i.p256dh, auth: i.auth } }, JSON.stringify(aviso), { TTL: 86400 });
    } catch (e: any) {
      if (e?.statusCode === 404 || e?.statusCode === 410) await admin.from("push_inscricoes").delete().eq("id", i.id);
    }
  }
}

function pngDoDataUrl(texto: string): Uint8Array | null {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(texto);
  if (!m) return null;
  let bytes: Uint8Array;
  try {
    const bin = atob(m[1]);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch {
    return null;
  }
  const assinaturaPng = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 100 || bytes.length > MAX_IMAGEM || assinaturaPng.some((b, i) => bytes[i] !== b)) return null;
  return bytes;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  if (req.method === "GET") {
    const token = new URL(req.url).searchParams.get("token") ?? "";
    if (!/^[0-9a-f]{64}$/.test(token)) return json({ ok: false, motivo: MOTIVOS.invalido });
    const { data, error } = await admin.rpc("triagem_link_abrir", { p_token: token });
    if (error) return json({ ok: false, motivo: "Não consegui abrir agora. Tente de novo em instantes." }, 500);
    const d = data as any;
    if (!d?.ok) return json({ ok: false, motivo: MOTIVOS[d?.motivo] ?? MOTIVOS.invalido, respondida: d?.motivo === "respondida" });
    const { id: _id, planejamento_id: _p, ...publico } = d;
    return json(publico);
  }
  if (req.method !== "POST") return json({ erro: "Use POST." }, 405);

  const corpo = await req.json().catch(() => null);
  const token = String(corpo?.token ?? "");
  if (!/^[0-9a-f]{64}$/.test(token)) return json({ erro: MOTIVOS.invalido }, 400);
  const nome = String(corpo?.nome ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!nome) return json({ erro: "Escreva o seu nome completo." }, 400);
  const triagem = corpo?.triagem;
  if (!triagem || typeof triagem !== "object" || Array.isArray(triagem) || JSON.stringify(triagem).length > 25000) {
    return json({ erro: "Triagem inválida. Recarregue a página." }, 400);
  }
  if (triagem?.termo?.aceito !== true) return json({ erro: "Falta marcar \"Li e concordo\" no termo." }, 400);
  // Primeiro cadastro (ficha sem WhatsApp ou nascimento): a página manda os dois.
  const nascimento = /^\d{4}-\d{2}-\d{2}$/.test(String(corpo?.nascimento ?? "")) ? String(corpo.nascimento) : null;
  const whatsapp = String(corpo?.whatsapp ?? "").replace(/\D/g, "");
  if (whatsapp && (whatsapp.length < 10 || whatsapp.length > 13)) return json({ erro: "Escreva o seu WhatsApp com DDD." }, 400);
  const png = pngDoDataUrl(String(corpo?.imagem ?? ""));
  if (!png) return json({ erro: "Falta a sua assinatura. Assine com o dedo no quadro." }, 400);

  const { data: aberto, error: eAbrir } = await admin.rpc("triagem_link_abrir", { p_token: token });
  if (eAbrir) return json({ erro: "Não consegui enviar agora. Tente de novo." }, 500);
  const a = aberto as any;
  if (!a?.ok) return json({ erro: MOTIVOS[a?.motivo] ?? MOTIVOS.invalido }, 400);

  const caminho = `t/${a.planejamento_id}/${a.id}.png`;
  const { error: eUp } = await admin.storage.from("assinaturas").upload(caminho, png, { contentType: "image/png", upsert: true });
  if (eUp) return json({ erro: "Não consegui guardar a assinatura. Tente de novo." }, 500);

  const aparelho = String(req.headers.get("user-agent") ?? "").slice(0, 300);
  const registro = { ...triagem, link: { nome, em: new Date().toISOString() } };
  const base = { p_token: token, p_nome: nome, p_triagem: registro, p_imagem: caminho, p_aparelho: aparelho };
  let { error: eRec } = await admin.rpc("triagem_link_receber", { ...base, p_nascimento: nascimento, p_whatsapp: whatsapp || null });
  // Antes do SQL de 30/11/2026 a função não tem nascimento e WhatsApp: grava sem eles.
  if (eRec && (eRec.code === "PGRST202" || /could not find the function/i.test(eRec.message ?? ""))) {
    ({ error: eRec } = await admin.rpc("triagem_link_receber", base));
  }
  if (eRec) {
    await admin.storage.from("assinaturas").remove([caminho]).catch(() => {});
    return json({ erro: eRec.message || "Não consegui enviar. Tente de novo." }, 400);
  }
  try {
    await avisar(nome, a.planejamento_id, a.sessao, String(triagem?.situacao ?? "sem"));
  } catch (e) {
    console.error("aviso", (e as Error).message);
  }
  return json({ ok: true });
});
