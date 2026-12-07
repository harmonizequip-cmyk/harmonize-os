import type { SupabaseClient } from "@supabase/supabase-js";
import { buscarTodas } from "./buscar-todas";
import { ehFaltaDeTabelaWa, type ClienteDaConversa, type ConversaWa, type MensagemWa } from "./whatsapp";

// Carga das Conversas do WhatsApp (wa_conversas, wa_mensagens). Sem o SQL
// rodado, as telas mostram "Falta rodar o SQL das conversas".

export const COLUNAS_CONVERSA =
  "id, contato, telefone, client_id, nome_perfil, ultima_mensagem, ultima_tipo, ultima_direcao, ultima_em, nao_lidas, janela_ate, arquivada, created_at";
export const COLUNAS_MENSAGEM =
  "id, conversa_id, direcao, origem, tipo, texto, midia_path, midia_mime, midia_nome, midia_erro, status, erro, editada_em, apagada_em, enviada_em";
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
): Promise<{ faltaSql: true } | { faltaSql: false; conversas: ConversaWa[]; clientes: Record<string, ClienteDaConversa> }> {
  const teste = await supabase.from("wa_conversas").select("id").limit(1);
  if (ehFaltaDeTabelaWa(teste.error)) return { faltaSql: true };
  if (teste.error) throw new Error(`Não consegui carregar as conversas: ${teste.error.message}`);
  const conversas = await buscarTodas<ConversaWa>((de, ate) =>
    supabase.from("wa_conversas").select(COLUNAS_CONVERSA).order("id").range(de, ate)
  );
  const clientes = await clientesPorId(
    supabase,
    conversas.map((c) => c.client_id).filter((x): x is string => !!x)
  );
  return { faltaSql: false, conversas, clientes };
}

export async function carregarConversa(
  supabase: SupabaseClient,
  id: string
): Promise<
  | { faltaSql: true }
  | { faltaSql: false; conversa: ConversaWa | null; cliente: ClienteDaConversa | null; mensagens: MensagemWa[]; temMais: boolean }
> {
  const { data, error } = await supabase.from("wa_conversas").select(COLUNAS_CONVERSA).eq("id", id).maybeSingle();
  if (ehFaltaDeTabelaWa(error)) return { faltaSql: true };
  if (error) throw new Error(`Não consegui carregar a conversa: ${error.message}`);
  if (!data) return { faltaSql: false, conversa: null, cliente: null, mensagens: [], temMais: false };
  const conversa = data as ConversaWa;
  const [msgs, clientes] = await Promise.all([
    supabase
      .from("wa_mensagens")
      .select(COLUNAS_MENSAGEM)
      .eq("conversa_id", id)
      .order("enviada_em", { ascending: false })
      .limit(MENSAGENS_POR_VEZ + 1),
    conversa.client_id ? clientesPorId(supabase, [conversa.client_id]) : Promise.resolve({} as Record<string, ClienteDaConversa>),
  ]);
  if (msgs.error) throw new Error(`Não consegui carregar as mensagens: ${msgs.error.message}`);
  const linhas = (msgs.data ?? []) as MensagemWa[];
  return {
    faltaSql: false,
    conversa,
    cliente: conversa.client_id ? clientes[conversa.client_id] ?? null : null,
    mensagens: linhas.slice(0, MENSAGENS_POR_VEZ),
    temMais: linhas.length > MENSAGENS_POR_VEZ,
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
