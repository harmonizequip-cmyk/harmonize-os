// Função "whatsapp-webhook" (Supabase Edge Function, SEM login: verify_jwt = false).
// Recebe os webhooks da Telnyx do WhatsApp da Harmonize (coexistência) e grava
// em wa_conversas / wa_mensagens. Conversas do WhatsApp, etapa 1 (07/12/2026).
//
//   message.received          -> mensagem da pessoa (texto, foto, áudio, documento...)
//   message.echo              -> o dono mandou pelo WhatsApp Business do celular
//   message.sent / finalized / read -> situação do que o app mandou
//   whatsapp.account.update   -> o número saiu ou voltou (aviso em notificacoes)
//
// Segurança: só aceita evento com a assinatura Ed25519 da Telnyx (segredo
// TELNYX_PUBLIC_KEY, a chave pública do portal) e carimbo de até 5 minutos.
// Repetir o mesmo evento não duplica (telnyx_id e wamid únicos no banco).
// Responde 200 logo depois de gravar; a mídia é baixada em seguida (fica na
// pasta privada "whatsapp" do Storage) e, se falhar, o texto não se perde.
// Leitura do evento em ./telnyx.ts (cópia de lib/whatsapp-telnyx.ts).
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  MIDIA_MAX_BYTES,
  caminhoMidiaRecebida,
  ehUrlTelnyx,
  normalizarEvento,
  verificarAssinatura,
  type MensagemNormalizada,
} from "./telnyx.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const API = "https://api.telnyx.com/v2";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

function resposta(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });
}

// Baixa a mídia da mensagem e guarda em recebidas/<conversa>/<mensagem>.<ext>.
// A chave da API só vai para link da própria Telnyx. Sem link, tenta o
// download pela API de mídia com o id (dedução: a especificação não diz
// como a mídia do WhatsApp recebido chega).
async function baixarMidia(msg: MensagemNormalizada, mensagemId: string, conversaId: string) {
  const midia = msg.midia;
  if (!midia) return;
  const chave = Deno.env.get("TELNYX_API_KEY") ?? "";
  try {
    if (midia.tamanho && midia.tamanho > MIDIA_MAX_BYTES) throw new Error("Arquivo maior que 20 MB: abra no celular.");
    let url = midia.url;
    let comChave = !!url && ehUrlTelnyx(url);
    if (!url && midia.id) {
      url = `${API}/media/${encodeURIComponent(midia.id)}/download`;
      comChave = true;
    }
    if (!url) throw new Error("A Telnyx não mandou o link do arquivo.");
    const headers: Record<string, string> = {};
    if (comChave && chave) headers.Authorization = `Bearer ${chave}`;
    const r = await fetch(url, { headers });
    if (!r.ok) throw new Error(`Não consegui baixar o arquivo (${r.status}).`);
    const tam = Number(r.headers.get("content-length") ?? "0");
    if (tam > MIDIA_MAX_BYTES) throw new Error("Arquivo maior que 20 MB: abra no celular.");
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (bytes.byteLength > MIDIA_MAX_BYTES) throw new Error("Arquivo maior que 20 MB: abra no celular.");
    const mime = (midia.mime ?? r.headers.get("content-type") ?? "application/octet-stream").split(";")[0].trim();
    const caminho = caminhoMidiaRecebida(conversaId, mensagemId, midia.mime ?? mime, midia.nome);
    const { error } = await admin.storage.from("whatsapp").upload(caminho, bytes, { contentType: mime, upsert: true });
    if (error) throw new Error(`Não consegui guardar o arquivo: ${error.message}`);
    await admin.rpc("wa_midia_baixada", { p_mensagem: mensagemId, p_path: caminho, p_mime: mime, p_tamanho: bytes.byteLength, p_erro: null });
  } catch (e) {
    const erro = e instanceof Error ? e.message : String(e);
    console.error("mídia", mensagemId, erro);
    await admin.rpc("wa_midia_baixada", { p_mensagem: mensagemId, p_path: null, p_mime: midia.mime, p_tamanho: midia.tamanho, p_erro: erro });
  }
}

async function avisarConta(acao: string) {
  const textos: Record<string, [string, string]> = {
    ACCOUNT_OFFBOARDED: ["WhatsApp desligado do app", "O número da Harmonize saiu da Telnyx. As conversas novas não chegam mais ao app até ligar de novo."],
    PARTNER_REMOVED: ["WhatsApp desligado do app", "A Telnyx foi tirada da conta do WhatsApp Business. As conversas novas não chegam mais ao app."],
    ACCOUNT_RECONNECTED: ["WhatsApp ligado de novo", "O número da Harmonize voltou a mandar as conversas para o app."],
  };
  const [titulo, texto] = textos[acao] ?? ["Aviso da conta do WhatsApp", `A Meta avisou: ${acao}.`];
  const { error } = await admin.from("notificacoes").insert({ tipo: "whatsapp", titulo, texto, url: "/conversas" });
  if (error) console.error("notificação", error.message);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return resposta({ erro: "Use POST." }, 405);
  const chavePublica = Deno.env.get("TELNYX_PUBLIC_KEY");
  if (!chavePublica) return resposta({ erro: "Falta a chave pública da Telnyx (TELNYX_PUBLIC_KEY)." }, 503);

  const corpo = await req.text();
  const conferida = await verificarAssinatura({
    corpo,
    timestamp: req.headers.get("telnyx-timestamp"),
    assinatura: req.headers.get("telnyx-signature-ed25519"),
    chavePublica,
  });
  if (!conferida.ok) {
    console.warn("assinatura recusada:", conferida.motivo);
    return resposta({ erro: "Assinatura inválida." }, 401);
  }

  let json: unknown;
  try {
    json = JSON.parse(corpo);
  } catch {
    return resposta({ ok: true, ignorado: "corpo ilegível" });
  }
  const ev = normalizarEvento(json);

  try {
    switch (ev.evento) {
      case "mensagem": {
        const { data, error } = await admin.rpc("wa_receber_mensagem", {
          p: {
            direcao: ev.direcao,
            origem: ev.origem,
            telnyx_id: ev.telnyxId,
            wamid: ev.wamid,
            contato: ev.contato,
            telefone: ev.telefone,
            nome_perfil: ev.nomePerfil,
            tipo: ev.tipo,
            texto: ev.texto,
            midia_mime: ev.midia?.mime ?? null,
            midia_nome: ev.midia?.nome ?? null,
            midia_tamanho: ev.midia?.tamanho ?? null,
            enviada_em: ev.enviadaEm,
          },
        });
        // Erro no banco: 500 para a Telnyx tentar de novo (gravar é idempotente).
        if (error) throw new Error(error.message);
        const r = data as { id: string; conversa_id: string; nova: boolean };
        if (r?.nova && ev.midia) {
          const tarefa = baixarMidia(ev, r.id, r.conversa_id);
          if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(tarefa);
          else await tarefa;
        }
        return resposta({ ok: true, nova: !!r?.nova });
      }
      case "status": {
        const { error } = await admin.rpc("wa_atualizar_status", { p_telnyx_id: ev.telnyxId, p_status: ev.status, p_erro: ev.erro });
        if (error) throw new Error(error.message);
        return resposta({ ok: true });
      }
      case "edicao":
      case "apagada": {
        const { error } = await admin.rpc("wa_mudar_mensagem", {
          p_original: ev.original,
          p_acao: ev.evento === "edicao" ? "editar" : "apagar",
          p_texto: ev.evento === "edicao" ? ev.texto : null,
        });
        if (error) throw new Error(error.message);
        return resposta({ ok: true });
      }
      case "conta":
        await avisarConta(ev.acao);
        return resposta({ ok: true });
      default:
        return resposta({ ok: true, ignorado: ev.motivo });
    }
  } catch (e) {
    const erro = e instanceof Error ? e.message : String(e);
    console.error("webhook", erro);
    return resposta({ erro }, 500);
  }
});
