// Função "whatsapp-ia" (Supabase Edge Function, etapa 2 das Conversas do
// WhatsApp, 07/12/2026): a IA lê as conversas e faz o trabalho de CRM.
//
// Quem chama: o relógio do banco (pg_cron, job harmonize-whatsapp-ia, a cada
// 10 minutos), com o cabeçalho x-whatsapp-ia-segredo igual ao segredo do cofre
// harmonize_whatsapp_ia_segredo (lido por whatsapp_ia_segredo(), só
// service_role). Publicada sem verificação de JWT; sem o segredo certo, recusa.
//
// Em cada rodada: pega até 15 conversas com mensagens ainda não lidas pela IA
// cuja última mensagem tem 5 minutos ou mais (wa_ia_pendentes), monta o
// contexto (wa_ia_contexto), chama a IA com uma ferramenta só
// (registrar_analise), confere a resposta (ia.ts, cópia de lib/whatsapp-ia.ts)
// e grava por wa_ia_registrar, que valida cada ação de novo, aplica ou deixa
// como sugestão e guarda o necessário para desfazer. Para antes de ~120 s.
// A IA NUNCA manda mensagem: a resposta sugerida só aparece na tela.
//
// Custo: cada chamada vai para assistente_uso no nome do dono e conta no
// limite do mês (ASSISTENTE_LIMITE_MENSAL_USD). Passou do limite, a rodada
// para e as mensagens ficam esperando o mês seguinte (ou o limite subir).
//
// Segredos: ANTHROPIC_API_KEY (o mesmo do assistente). Opcionais:
// WHATSAPP_IA_MODELO e ASSISTENTE_LIMITE_MENSAL_USD.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  FERRAMENTA_ANALISE,
  NOME_FERRAMENTA,
  SISTEMA_IA,
  anexosParaIa,
  custoUsd,
  montarPedido,
  normalizarAnalise,
  type ContextoIa,
} from "./ia.ts";
import { CAMADA_HARMONIZE, GUIA_MESTRE } from "./neurovendas.ts";
import { validarMensagem } from "./validar-mensagem.ts";

const VAPID_PUBLIC = "BHKPTBT935k49O-6dnrhtF9lwBDNnKU5k45Jl20NiHFa5oxrJESXamLGBIQI6oWH3mjr8Ah2uekyQXUg2-d3UNA";
const SITE = "https://harmonize-os.vercel.app";
const MODELO = Deno.env.get("WHATSAPP_IA_MODELO") || "claude-haiku-5-5";
const LIMITE_MENSAL_USD = Number(Deno.env.get("ASSISTENTE_LIMITE_MENSAL_USD") || "20");
const MAX_CONVERSAS = 15;
const PRAZO_MS = 120_000;
const PRAZO_CHAMADA_MS = 30_000;
const MAX_AVISOS = 5;

// US$ por milhão de tokens (entrada, saída, leitura de cache, escrita de cache).
// Modelo fora da lista conta pelo preço mais alto, para o limite do mês não ficar frouxo.
const PRECOS: Record<string, [number, number, number, number]> = {
  "claude-haiku-5-5": [1, 5, 0.1, 1.25],
};
const PRECO_RESERVA: [number, number, number, number] = [5, 25, 0.5, 6.25];

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });
}

function inicioDoMesIso(): string {
  // Mês de Brasília (UTC-3).
  const agora = new Date(Date.now() - 3 * 3600 * 1000);
  return new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), 1, 3, 0, 0)).toISOString();
}

// Conferência da resposta sugerida: as mesmas regras do botão "Melhorar com neurovendas".
const conferir = (m: string) =>
  validarMensagem(m, { limite: 600, variaveis: null }).filter((c) => !c.ok).map((c) => (c.nivel === "erro" ? "" : "Aviso: ") + c.texto);

const SISTEMA = [
  { type: "text", text: `${SISTEMA_IA}\n\n# Guia de neurovendas para a resposta sugerida\n\n${GUIA_MESTRE}\n\n${CAMADA_HARMONIZE}`, cache_control: { type: "ephemeral" } },
];

type Uso = { entrada: number; saida: number; cacheLeitura: number; cacheEscrita: number };

async function baixarAnexo(path: string, mime: string): Promise<Record<string, unknown> | null> {
  const { data, error } = await admin.storage.from("whatsapp").download(path);
  if (error || !data) return null;
  const bytes = new Uint8Array(await data.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const base64 = btoa(bin);
  if (mime === "application/pdf") return { type: "document", source: { type: "base64", media_type: mime, data: base64 } };
  return { type: "image", source: { type: "base64", media_type: mime, data: base64 } };
}

/** Uma chamada à IA. Devolve o input da ferramenta (ou null) e o uso; erro de rede ou da API vira exceção. */
async function chamarIa(chave: string, mensagens: unknown[], uso: Uso): Promise<{ entrada: unknown | null; conteudo: unknown[] }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PRAZO_CHAMADA_MS);
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: ctrl.signal,
      headers: { "x-api-key": chave, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODELO, max_tokens: 2500, system: SISTEMA, tools: [FERRAMENTA_ANALISE], messages: mensagens }),
    });
    if (!r.ok) throw new Error(`API ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const dados = await r.json();
    const u = dados.usage ?? {};
    uso.entrada += Number(u.input_tokens ?? 0);
    uso.saida += Number(u.output_tokens ?? 0);
    uso.cacheLeitura += Number(u.cache_read_input_tokens ?? 0);
    uso.cacheEscrita += Number(u.cache_creation_input_tokens ?? 0);
    const conteudo = (dados.content ?? []) as { type: string; name?: string; input?: unknown }[];
    const ferramenta = conteudo.find((b) => b.type === "tool_use" && b.name === NOME_FERRAMENTA);
    return { entrada: ferramenta?.input ?? null, conteudo };
  } finally {
    clearTimeout(timer);
  }
}

Deno.serve(async (req) => {
  const inicio = Date.now();
  if (req.method !== "POST") return json({ erro: "Use POST." }, 405);

  const { data: segredo } = await admin.rpc("whatsapp_ia_segredo");
  if (!segredo || req.headers.get("x-whatsapp-ia-segredo") !== segredo) return json({ erro: "Não autorizado." }, 401);

  const { data: cfg } = await admin.from("settings").select("preferencias").limit(1).maybeSingle();
  const pref = (cfg?.preferencias as Record<string, any> | null)?.whatsappIa ?? {};
  if (pref.ativa === false) return json({ ok: true, motivo: "IA do WhatsApp desligada em Configurações" });

  const chave = Deno.env.get("ANTHROPIC_API_KEY");
  if (!chave) return json({ erro: "Falta o segredo ANTHROPIC_API_KEY." }, 503);

  // O dono: administrador ativo mais antigo (não visualização, não cliente). O custo vai no nome dele.
  const { data: dono } = await admin
    .from("profiles")
    .select("id")
    .eq("is_admin", true)
    .eq("active", true)
    .eq("somente_leitura", false)
    .is("cliente_id", null)
    .order("created_at")
    .limit(1)
    .maybeSingle();
  if (!dono?.id) return json({ erro: "Nenhum administrador ativo." }, 500);

  const { data: usoMes } = await admin.from("assistente_uso").select("custo_usd").eq("user_id", dono.id).gte("created_at", inicioDoMesIso());
  let gasto = (usoMes ?? []).reduce((s: number, u: any) => s + Number(u.custo_usd), 0);
  if (gasto >= LIMITE_MENSAL_USD) return json({ ok: true, motivo: "limite do mês da IA atingido; mensagens ficam esperando" });

  const { data: pendentes, error: erroPend } = await admin.rpc("wa_ia_pendentes", { p_limite: MAX_CONVERSAS, p_espera_min: 5 });
  if (erroPend) return json({ erro: erroPend.message }, 500);

  const precos = PRECOS[MODELO] ?? PRECO_RESERVA;
  const resultado = { conversas: 0, so_marcadas: 0, aplicadas: 0, sugeridas: 0, ignoradas: 0, falhas: [] as string[], parou: "" };
  const avisos: { title: string; body: string; url: string; tag: string }[] = [];

  for (const p of (pendentes ?? []) as { conversa_id: string; novas: number; tem_entrada: boolean }[]) {
    if (Date.now() - inicio > PRAZO_MS - PRAZO_CHAMADA_MS) { resultado.parou = "prazo"; break; }
    if (gasto >= LIMITE_MENSAL_USD) { resultado.parou = "limite do mês"; break; }

    const { data: ctxBruto, error: erroCtx } = await admin.rpc("wa_ia_contexto", { p_conversa: p.conversa_id, p_max: 40 });
    if (erroCtx || !ctxBruto) { resultado.falhas.push(`${p.conversa_id}: contexto`); continue; }
    const ctx = ctxBruto as ContextoIa;

    // Só mensagens do próprio dono (nada da cliente): não há o que ler.
    if (!p.tem_entrada) {
      await admin.rpc("wa_ia_marcar_processadas", { p_conversa: p.conversa_id, p_ate: ctx.gerado_em });
      resultado.so_marcadas++;
      continue;
    }

    const anexos = anexosParaIa(ctx.mensagens);
    const blocosAnexo: Record<string, unknown>[] = [];
    const anexadas: string[] = [];
    for (const m of anexos) {
      const b = m.midia_path && m.midia_mime ? await baixarAnexo(m.midia_path, m.midia_mime.toLowerCase()) : null;
      if (b) { blocosAnexo.push(b); anexadas.push(m.id); }
    }
    const pedido = montarPedido(ctx, anexadas);
    const mensagens: unknown[] = [{ role: "user", content: [{ type: "text", text: pedido }, ...blocosAnexo] }];

    const uso: Uso = { entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita: 0 };
    let entrada: unknown | null = null;
    let erroApi = "";
    try {
      const r1 = await chamarIa(chave, mensagens, uso);
      entrada = r1.entrada;
      if (!entrada) {
        // Respondeu em texto: refaz o pedido (sem a resposta anterior), insistindo na ferramenta.
        const refeito = [{
          role: "user",
          content: [
            { type: "text", text: `${pedido}\n\nResponda SOMENTE chamando a ferramenta ${NOME_FERRAMENTA}, sem texto.` },
            ...blocosAnexo,
          ],
        }];
        const r2 = await chamarIa(chave, refeito, uso);
        entrada = r2.entrada;
      }
    } catch (e) {
      erroApi = (e as Error).message;
    }

    const custo = custoUsd(precos, uso);
    if (uso.entrada || uso.saida) {
      gasto += custo;
      await admin.from("assistente_uso").insert({
        user_id: dono.id,
        conversa_id: null,
        modelo: MODELO,
        tokens_entrada: uso.entrada,
        tokens_saida: uso.saida,
        tokens_cache_leitura: uso.cacheLeitura,
        tokens_cache_escrita: uso.cacheEscrita,
        custo_usd: custo,
      });
    }

    if (erroApi) {
      // Erro da IA ou da rede: as mensagens ficam pendentes para a próxima rodada.
      resultado.falhas.push(`${p.conversa_id}: ${erroApi.slice(0, 120)}`);
      if (/API (401|403|429|5\d\d)/.test(erroApi) || /abort/i.test(erroApi)) { resultado.parou = "IA indisponível"; break; }
      continue;
    }
    if (!entrada) {
      // Duas vezes sem a ferramenta: marca como lidas para não gastar de novo em laço.
      await admin.rpc("wa_ia_marcar_processadas", { p_conversa: p.conversa_id, p_ate: ctx.gerado_em });
      resultado.falhas.push(`${p.conversa_id}: IA não usou a ferramenta`);
      continue;
    }

    const analise = normalizarAnalise(entrada, ctx, conferir);
    const { data: reg, error: erroReg } = await admin.rpc("wa_ia_registrar", {
      p_conversa: p.conversa_id,
      p_analise: analise,
      p_ate: ctx.gerado_em,
    });
    if (erroReg) { resultado.falhas.push(`${p.conversa_id}: ${erroReg.message.slice(0, 120)}`); continue; }
    resultado.conversas++;
    resultado.aplicadas += Number(reg?.aplicadas ?? 0);
    resultado.sugeridas += Number(reg?.sugeridas ?? 0);
    resultado.ignoradas += Number(reg?.ignoradas ?? 0);
    for (const a of (reg?.avisos ?? []) as { titulo: string; texto: string; url: string }[]) {
      avisos.push({ title: a.titulo, body: a.texto, url: a.url, tag: `whatsapp-ia-${p.conversa_id}` });
    }
  }

  // Avisos no celular (comprovante e data pedida). O histórico (notificacoes) já foi gravado no banco.
  let enviados = 0;
  if (avisos.length) {
    try {
      const { data: seg } = await admin.rpc("alertas_segredos").single();
      if ((seg as any)?.vapid_private) {
        webpush.setVapidDetails(SITE, VAPID_PUBLIC, (seg as any).vapid_private);
        const { data: internos } = await admin.from("profiles").select("id").eq("active", true).eq("somente_leitura", false).is("cliente_id", null);
        const ids = (internos ?? []).map((x: any) => x.id as string);
        const { data: inscricoes } = ids.length
          ? await admin.from("push_inscricoes").select("id, endpoint, p256dh, auth").in("user_id", ids)
          : { data: [] };
        for (const i of (inscricoes ?? []) as any[]) {
          for (const aviso of avisos.slice(0, MAX_AVISOS)) {
            try {
              await webpush.sendNotification({ endpoint: i.endpoint, keys: { p256dh: i.p256dh, auth: i.auth } }, JSON.stringify(aviso), { TTL: 60 * 60 * 6 });
              enviados++;
            } catch (e: any) {
              if (e?.statusCode === 404 || e?.statusCode === 410) {
                await admin.from("push_inscricoes").delete().eq("id", i.id);
                break;
              }
            }
          }
        }
      }
    } catch (e) {
      console.error("push", (e as Error).message);
    }
  }

  return json({ ok: true, modelo: MODELO, pendentes: (pendentes ?? []).length, ...resultado, avisos_enviados: enviados, segundos: Math.round((Date.now() - inicio) / 1000) });
});
