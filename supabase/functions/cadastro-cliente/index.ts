// Função "cadastro-cliente" (Supabase Edge Function, sem login): o formulário
// que a cliente preenche sozinha em /cadastro/<token> para ganhar acesso ao
// Planejador e à Contourline Academy (quem cadastra na Academy é o dono).
// Também atende o link de indicação de cada cliente (POST { acao: "indicacao", codigo }).
//
//   GET  ?token=...                      -> o link vale? + o que já se sabe dela
//   POST { token, dados: {...}, senha }  -> cria o login dela e atualiza/cria o cadastro
//
// O token (convites_cadastro, uso único, 14 dias) é a única chave: sem ele nada
// acontece. O login nasce sem acesso nenhum; quem libera é o dono, na ficha da
// cliente (liberar_acesso_planejador). Avisa o dono no celular.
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

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

function json(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

// Mesma regra do Auth (lib/senha.ts): 8+ caracteres, minúscula, maiúscula e número.
function problemaSenha(s: string): string | null {
  if (s.length < 8) return "A senha precisa ter pelo menos 8 caracteres.";
  if (!/[a-z]/.test(s)) return "A senha precisa ter pelo menos uma letra minúscula.";
  if (!/[A-Z]/.test(s)) return "A senha precisa ter pelo menos uma letra maiúscula.";
  if (!/\d/.test(s)) return "A senha precisa ter pelo menos um número.";
  return null;
}

const CAMPOS = [
  "nome_completo", "tratamento", "nome_exibicao", "whatsapp", "email", "documento", "clinica", "endereco", "cidade", "uf",
  // Como conheceu a Harmonize (código e rótulo da lista de origens) e quem indicou.
  "como_conheceu", "como_conheceu_rotulo", "indicado_por",
  // Profissão (código da lista de lib/profissao.ts) e especialidade, 03/12/2026.
  "profissao", "especialidade",
];

// Opções de "Como conheceu a Harmonize?": as origens de Configurações > Listas
// (settings.preferencias.listas.origens), sem "Formulário". Padrão = lib/preferencias.ts.
const ORIGENS_PADRAO = [
  { valor: "indicacao", rotulo: "Indicação" },
  { valor: "instagram", rotulo: "Instagram" },
  { valor: "whatsapp", rotulo: "WhatsApp" },
  { valor: "outro", rotulo: "Outro" },
];
// Também o WhatsApp da Harmonize (Configurações > Empresa), para o botão "Falar com a Harmonize".
async function configDoFormulario(): Promise<{ origens: { valor: string; rotulo: string }[]; whatsapp: string | null }> {
  try {
    const { data } = await admin.from("settings").select("preferencias").eq("id", true).maybeSingle();
    const prefs = (data as any)?.preferencias;
    const zap = String(prefs?.empresa?.whatsapp ?? "").replace(/\D/g, "");
    const whatsapp = zap.length >= 10 && zap.length <= 13 ? zap : null;
    const lista = prefs?.listas?.origens;
    if (!Array.isArray(lista)) return { origens: ORIGENS_PADRAO, whatsapp };
    const ok = lista
      .map((o: any) => ({ valor: String(o?.valor ?? "").trim(), rotulo: String(o?.rotulo ?? "").trim().slice(0, 40) }))
      .filter((o) => /^[a-z0-9_]{1,40}$/.test(o.valor) && o.rotulo && o.valor !== "formulario");
    return { origens: ok.length ? ok : ORIGENS_PADRAO, whatsapp };
  } catch {
    return { origens: ORIGENS_PADRAO, whatsapp: null };
  }
}

// Datas de interesse (05/12/2026): cópia de lib/datas-interesse.ts (datasInteresseValidas e textoDatasInteresse).
const DATAS_INTERESSE_MAX = 6;
function hojeBrasilia(): string {
  return new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
}
function datasInteresseValidas(lista: unknown, hoje: string): string[] {
  if (!Array.isArray(lista)) return [];
  const boas = new Set<string>();
  for (const v of lista) {
    const s = String(v ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s <= hoje) continue;
    const d = new Date(`${s}T12:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s || d.getUTCDay() === 0) continue;
    boas.add(s);
  }
  return [...boas].sort().slice(0, DATAS_INTERESSE_MAX);
}
function dm(iso: string) {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}
function textoDatasInteresse(datas: string[]): string {
  return `Datas de interesse (pelo formulário): ${datas.map(dm).join(", ")}. Se alguma ficar livre, oferecer.`;
}

async function avisar(nome: string, clientId: string, novo: boolean, comoConheceu: string | null, indicou: string | null, datas: string[] = []) {
  const { data: seg } = await admin.rpc("alertas_segredos").single();
  if (!(seg as any)?.vapid_private) return;
  webpush.setVapidDetails(SITE, VAPID_PUBLIC, (seg as any).vapid_private);
  const { data: inscricoes } = await admin.from("push_inscricoes").select("id, endpoint, p256dh, auth");
  const url = `/clientes/${clientId}`;
  const aviso = {
    title: `📋 ${nome} preencheu o cadastro`,
    body: `${novo ? "Cadastro novo criado" : "Cadastro atualizado"}${comoConheceu ? `. Conheceu por ${indicou ? `indicação de ${indicou}` : comoConheceu}` : ""}${datas.length ? `. Quer alugar em ${datas.map((d) => d.slice(8, 10) + "/" + d.slice(5, 7)).join(", ")}` : ""}. Toque para liberar o Planejador e a Academy.`,
    url,
    tag: `cadastro-cliente-${clientId}`,
    actions: [{ action: "ver", title: "Liberar acesso", url }],
  };
  // Histórico das notificações (tela Avisos). Sem o SQL do histórico, só não grava.
  try {
    await admin.from("notificacoes").insert({ tipo: "cadastro", titulo: aviso.title, texto: aviso.body, url });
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  if (req.method === "GET") {
    const token = new URL(req.url).searchParams.get("token") ?? "";
    if (!/^[0-9a-f]{64}$/.test(token)) return json({ valido: false, motivo: "Link inválido." });
    const { data, error } = await admin.rpc("convite_cadastro_abrir", { p_token: token });
    if (error) return json({ valido: false, motivo: "Não consegui abrir o cadastro agora. Tente de novo." }, 500);
    if (!(data as any)?.valido) return json(data);
    const cfg = await configDoFormulario();
    return json({ ...(data as object), origens: cfg.origens, whatsapp_harmonize: cfg.whatsapp });
  }
  if (req.method !== "POST") return json({ erro: "Use POST." }, 405);

  const corpo = await req.json().catch(() => null);

  // Link de indicação (/indicacao/<codigo>): abre um formulário de 7 dias amarrado a quem indicou.
  if (corpo?.acao === "indicacao") {
    const codigo = String(corpo?.codigo ?? "").trim().toLowerCase();
    if (!/^[a-z0-9]{6,16}$/.test(codigo)) return json({ erro: "Link de indicação inválido." }, 400);
    const { data: tok, error: eTok } = await admin.rpc("indicacao_criar_convite", { p_codigo: codigo });
    if (eTok || !tok) return json({ erro: eTok?.message || "Link de indicação inválido." }, 400);
    return json({ token: tok });
  }

  const token = String(corpo?.token ?? "");
  const senha = String(corpo?.senha ?? "");
  if (!/^[0-9a-f]{64}$/.test(token)) return json({ erro: "Link inválido." }, 400);
  const dados: Record<string, string> = {};
  for (const k of CAMPOS) {
    const v = corpo?.dados?.[k];
    if (v != null && String(v).trim()) dados[k] = String(v).trim().slice(0, 200);
  }
  // Outros endereços de atendimento (03/12/2026): até 3, cada um com cidade.
  const enderecosExtras = (Array.isArray(corpo?.dados?.enderecos_extras) ? corpo.dados.enderecos_extras : [])
    .map((e: any) => ({
      endereco: String(e?.endereco ?? "").trim().slice(0, 200),
      cidade: String(e?.cidade ?? "").trim().slice(0, 80),
      uf: String(e?.uf ?? "").trim().slice(0, 2),
    }))
    .filter((e: { cidade: string }) => e.cidade)
    .slice(0, 3);
  const email = (dados.email ?? "").toLowerCase();
  if (!dados.nome_completo || !dados.whatsapp || !/^\S+@\S+\.\S+$/.test(email)) {
    return json({ erro: "Preencha nome completo, WhatsApp e um e-mail válido." }, 400);
  }
  const ruim = problemaSenha(senha);
  if (ruim) return json({ erro: ruim }, 400);

  const { data: aberto } = await admin.rpc("convite_cadastro_abrir", { p_token: token });
  if (!(aberto as any)?.valido) return json({ erro: (aberto as any)?.motivo ?? "Link inválido." }, 400);

  // Segurança: e-mail de login da equipe (dono, funcionário, visualização) ou de outra
  // cliente não serve para este cadastro. Sem o SQL de 05/11, confere direto no perfil.
  const { data: recusa, error: eRecusa } = await admin.rpc("cadastro_email_recusado", { p_token: token, p_email: email });
  if (!eRecusa && typeof recusa === "string" && recusa) return json({ erro: recusa }, 400);
  if (eRecusa) {
    const { data: perfis } = await admin.from("profiles").select("cliente_id").eq("email", email).limit(1);
    if ((perfis ?? []).some((p: any) => !p.cliente_id)) {
      return json({ erro: "Este e-mail já é usado num acesso da equipe da Harmonize. Use outro e-mail." }, 400);
    }
  }

  // Login dela (sem acesso até o dono liberar). E-mail que já tem login: não troca a senha.
  let criado: string | null = null;
  let jaTinha = false;
  const { data: novoUser, error: erroUser } = await admin.auth.admin.createUser({ email, password: senha, email_confirm: true });
  if (erroUser) {
    if (!/already|registered|exists/i.test(erroUser.message)) {
      console.error("createUser", erroUser.message);
      return json({ erro: "Não consegui criar o login. Confira o e-mail e tente de novo." }, 400);
    }
    jaTinha = true;
  } else {
    criado = novoUser.user?.id ?? null;
  }

  const { data: res, error } = await admin.rpc("convite_cadastro_receber", {
    p_token: token,
    p_dados: enderecosExtras.length ? { ...dados, enderecos_extras: enderecosExtras } : dados,
    p_email_login: email,
  });
  if (error) {
    if (criado) await admin.auth.admin.deleteUser(criado);
    return json({ erro: error.message || "Não consegui salvar o cadastro." }, 400);
  }
  const r = res as { client_id: string; nome: string; tratamento: string | null; novo: boolean; como_conheceu?: string | null; indicado_por?: string | null };
  // Datas em que ela gostaria de alugar: viram anotação (o Encaixe lê e mostra ela
  // primeiro quando a data ficar livre). Falhar aqui não derruba o cadastro.
  const datasInteresse = datasInteresseValidas(corpo?.dados?.datas_interesse, hojeBrasilia());
  if (datasInteresse.length && r.client_id) {
    const { error: eAnot } = await admin
      .from("cliente_anotacoes")
      .insert({ client_id: r.client_id, texto: textoDatasInteresse(datasInteresse), origem: "formulario" });
    if (eAnot) console.error("datas_interesse", eAnot.message);
  }
  try {
    await avisar([r.tratamento, r.nome].filter(Boolean).join(" "), r.client_id, r.novo, r.como_conheceu ?? null, r.indicado_por ?? null, datasInteresse);
  } catch (e) {
    console.error("aviso", (e as Error).message);
  }
  return json({ ok: true, ja_tinha_login: jaTinha });
});
