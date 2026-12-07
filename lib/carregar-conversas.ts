import type { SupabaseClient } from "@supabase/supabase-js";
import { buscarTodas } from "./buscar-todas";
import { ehFaltaDeTabelaWa, type ClienteDaConversa, type ConversaWa, type MensagemWa } from "./whatsapp";
import type { AcaoIa } from "./whatsapp-ia";

// Carga das Conversas do WhatsApp (wa_conversas, wa_mensagens). Sem o SQL
// rodado, as telas mostram "Falta rodar o SQL das conversas". As colunas e a
// tabela da IA (etapa 2) são opcionais: sem o SQL delas, carrega sem a IA.

export const COLUNAS_CONVERSA =
  "id, contato, telefone, client_id, nome_perfil, ultima_mensagem, ultima_tipo, ultima_direcao, ultima_em, nao_lidas, janela_ate, arquivada, created_at";
export const COLUNAS_MENSAGEM =
  "id, conversa_id, direcao, origem, tipo, texto, midia_path, midia_mime, midia_nome, midia_erro, status, erro, editada_em, apagada_em, enviada_em";
/** Colunas da etapa 2 (IA). */
export const COLUNAS_CONVERSA_IA: string = COLUNAS_CONVERSA + ", ia_temperatura, ia_temperatura_motivo, ia_analisada_em, ia_analise";
export const COLUNAS_ACAO_IA = "id, conversa_id, client_id, tipo, resumo, dados, referencia, status, created_at, desfeita_em, resolvida_em";

/** Erro de coluna ou tabela da IA que ainda não existe (SQL da etapa 2 não rodado). */
export function ehFaltaDaIa(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "42703" || error.code === "PGRST204") return true;
  const m = error.message ?? "";
  return /(ia_temperatura|ia_analise|ia_analisada_em|wa_ia_acoes|wa_desfazer_acao_ia|wa_confirmar_sugestao|wa_descartar_sugestao)/i.test(m);
}

const COLUNAS_CLIENTE = "id, name, display_name, treatment, whatsapp, address";

/** Quantas mensagens a conversa abre (as mais recentes); "Ver mais antigas" busca o resto. */
export const MENSAGENS_POR_VEZ = 200;

async function clientesPorId(supabase: SupabaseClient, ids: string[]): Promise<Record<string, ClienteDaConversa>> {
  const unicos = [...new Set(ids)];
  const mapa: Record<string, ClienteDaConversa> = {};
  for (let i = 0; i < unicos.length; i += 200) {
    const { data, error } = await supabase.from("clients").select(COLUNAS_CLIENTE).in("id", unicos.slice(i, i + 200));
    if (error) throw new Error(`Não consegui carregar as clientes das conversas: ${error.message}`);
    for (const c of (data ?? []) as ClienteDaConversa[]) mapa[c.id] = c;
  }
  return mapa;
}

export async function carregarConversas(
  supabase: SupabaseClient
): Promise<
  | { faltaSql: true }
  | { faltaSql: false; conversas: ConversaWa[]; clientes: Record<string, ClienteDaConversa>; acoesIa: AcaoIa[]; temIa: boolean }
> {
  const teste = await supabase.from("wa_conversas").select("id").limit(1);
  if (ehFaltaDeTabelaWa(teste.error)) return { faltaSql: true };
  if (teste.error) throw new Error(`Não consegui carregar as conversas: ${teste.error.message}`);
  const testeIa = await supabase.from("wa_conversas").select("ia_temperatura").limit(1);
  const temIa = !testeIa.error;
  if (testeIa.error && !ehFaltaDaIa(testeIa.error)) throw new Error(`Não consegui carregar as conversas: ${testeIa.error.message}`);
  const conversas = await buscarTodas<ConversaWa>((de, ate) =>
    supabase.from("wa_conversas").select(temIa ? COLUNAS_CONVERSA_IA : COLUNAS_CONVERSA).order("id").range(de, ate).returns<ConversaWa[]>()
  );
  const [clientes, acoesIa] = await Promise.all([
    clientesPorId(
      supabase,
      conversas.map((c) => c.client_id).filter((x): x is string => !!x)
    ),
    temIa ? acoesRecentes(supabase, 14) : Promise.resolve([] as AcaoIa[]),
  ]);
  return { faltaSql: false, conversas, clientes, acoesIa, temIa };
}

/** Ações da IA dos últimos N dias (chips da lista e tela "O que a IA fez"). Sem a tabela, lista vazia. */
export async function acoesRecentes(supabase: SupabaseClient, dias: number, conversaId?: string): Promise<AcaoIa[]> {
  const desde = new Date(Date.now() - dias * 86400000).toISOString();
  const linhas = await buscarTodas<AcaoIa>((de, ate) => {
    let q = supabase.from("wa_ia_acoes").select(COLUNAS_ACAO_IA).gte("created_at", desde);
    if (conversaId) q = q.eq("conversa_id", conversaId);
    return q.order("created_at", { ascending: false }).order("id").range(de, ate);
  }).catch((e: Error) => {
    if (ehFaltaDaIa({ message: e.message })) return null;
    throw new Error(`Não consegui carregar o que a IA fez: ${e.message}`);
  });
  return linhas ?? [];
}

export async function carregarConversa(
  supabase: SupabaseClient,
  id: string
): Promise<
  | { faltaSql: true }
  | {
      faltaSql: false;
      conversa: ConversaWa | null;
      cliente: ClienteDaConversa | null;
      mensagens: MensagemWa[];
      temMais: boolean;
      acoesIa: AcaoIa[];
      temIa: boolean;
    }
> {
  let temIa = true;
  let r = await supabase.from("wa_conversas").select(COLUNAS_CONVERSA_IA).eq("id", id).maybeSingle();
  if (r.error && ehFaltaDaIa(r.error)) {
    temIa = false;
    r = await supabase.from("wa_conversas").select(COLUNAS_CONVERSA).eq("id", id).maybeSingle();
  }
  const { data, error } = r;
  if (ehFaltaDeTabelaWa(error)) return { faltaSql: true };
  if (error) throw new Error(`Não consegui carregar a conversa: ${error.message}`);
  if (!data) return { faltaSql: false, conversa: null, cliente: null, mensagens: [], temMais: false, acoesIa: [], temIa };
  const conversa = data as unknown as ConversaWa;
  const [msgs, clientes, acoesIa] = await Promise.all([
    supabase
      .from("wa_mensagens")
      .select(COLUNAS_MENSAGEM)
      .eq("conversa_id", id)
      .order("enviada_em", { ascending: false })
      .limit(MENSAGENS_POR_VEZ + 1),
    conversa.client_id ? clientesPorId(supabase, [conversa.client_id]) : Promise.resolve({} as Record<string, ClienteDaConversa>),
    temIa ? acoesRecentes(supabase, 30, id) : Promise.resolve([] as AcaoIa[]),
  ]);
  if (msgs.error) throw new Error(`Não consegui carregar as mensagens: ${msgs.error.message}`);
  const linhas = (msgs.data ?? []) as MensagemWa[];
  return {
    faltaSql: false,
    conversa,
    cliente: conversa.client_id ? clientes[conversa.client_id] ?? null : null,
    mensagens: linhas.slice(0, MENSAGENS_POR_VEZ),
    temMais: linhas.length > MENSAGENS_POR_VEZ,
    acoesIa,
    temIa,
  };
}

/** Conversa da cliente (a mais recente), para o link da ficha e de /conversas?cliente=. */
export async function conversaDaCliente(supabase: SupabaseClient, clientId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("wa_conversas")
    .select("id")
    .eq("client_id", clientId)
    .order("ultima_em", { ascending: false, nullsFirst: false })
    .limit(1);
  if (error) return null;
  return (data?.[0] as { id: string } | undefined)?.id ?? null;
}
