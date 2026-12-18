import type { SupabaseClient } from "@supabase/supabase-js";
import { buscarTodas } from "./buscar-todas";
import { acompanhamentosDoDia, INICIO_ACOMPANHAMENTO, type Acompanhamento } from "./acompanhamento-novas";

export interface ClienteAcompanhamento {
  id: string;
  name: string;
  display_name: string | null;
  treatment: string | null;
  whatsapp: string | null;
  city: string | null;
}

export interface ItemAcompanhamento extends Acompanhamento {
  cliente: ClienteAcompanhamento;
  /** Quantas locações ela já fez (2 ou mais = já voltou). */
  locacoes: number;
}

/**
 * Clientes novas na vez do acompanhamento de 30, 60 ou 90 dias
 * (lib/acompanhamento-novas.ts). Locações de HIPRO que contam (fora
 * mentoria), clientes fora teste e da tabela antiga, anotações do
 * acompanhamento. Erro derruba a carga (a tela mostra o erro).
 */
export async function carregarAcompanhamento(supabase: SupabaseClient, hoje: string): Promise<ItemAcompanhamento[]> {
  const [locacoes, mentorias] = await Promise.all([
    buscarTodas<{ id: string; client_id: string | null; event_date: string; event_date_end: string | null; equipment_id: string | null }>((de, ate) =>
      supabase
        .from("rentals_contabilizaveis")
        .select("id, client_id, event_date, event_date_end, equipment_id")
        .not("client_id", "is", null)
        .order("id")
        .range(de, ate)
    ),
    buscarTodas<{ id: string; rental_id: string | null }>((de, ate) =>
      supabase.from("calendar_events").select("id, rental_id").eq("is_mentoria", true).not("rental_id", "is", null).order("id").range(de, ate)
    ),
  ]);
  const ehMentoria = new Set(mentorias.map((m) => m.rental_id));
  const hipro = locacoes
    .filter((l) => l.client_id && l.equipment_id && !ehMentoria.has(l.id))
    .map((l) => ({ clientId: l.client_id as string, inicio: l.event_date, fim: l.event_date_end ?? l.event_date }));

  // Só interessa quem tem a primeira locação a partir do início do acompanhamento.
  const primeira = new Map<string, string>();
  for (const l of hipro) if (!primeira.has(l.clientId) || l.inicio < primeira.get(l.clientId)!) primeira.set(l.clientId, l.inicio);
  const ids = [...primeira].filter(([, d]) => d >= INICIO_ACOMPANHAMENTO).map(([id]) => id);
  if (ids.length === 0) return [];

  const [clientes, anotacoes] = await Promise.all([
    lerClientes(supabase, ids),
    buscarTodas<{ id: string; client_id: string; texto: string }>((de, ate) =>
      supabase
        .from("cliente_anotacoes")
        .select("id, client_id, texto")
        .in("client_id", ids)
        .order("id")
        .range(de, ate)
    ),
  ]);

  const porId = new Map(clientes.map((c) => [c.id, c]));
  const fora = new Set(ids.filter((id) => !porId.has(id)));
  const itens = acompanhamentosDoDia({
    locacoes: hipro.filter((l) => porId.has(l.clientId)),
    anotacoes: anotacoes.map((a) => ({ clientId: a.client_id, texto: a.texto })),
    hoje,
    fora,
  });
  const contagem = new Map<string, number>();
  for (const l of hipro) contagem.set(l.clientId, (contagem.get(l.clientId) ?? 0) + 1);
  return itens.map((i) => ({ ...i, cliente: porId.get(i.clientId)!, locacoes: contagem.get(i.clientId) ?? 1 }));
}

// Clientes fora teste e da tabela antiga (quem está na antiga já alugava antes
// do app). Sem a coluna tabela_antiga, lê sem ela.
async function lerClientes(supabase: SupabaseClient, ids: string[]): Promise<ClienteAcompanhamento[]> {
  const campos = "id, name, display_name, treatment, whatsapp, city";
  const com = await supabase.from("clients").select(`${campos}, tabela_antiga`).in("id", ids).eq("is_test", false);
  if (!com.error) return ((com.data ?? []) as (ClienteAcompanhamento & { tabela_antiga: boolean | null })[]).filter((c) => !c.tabela_antiga);
  const sem = await supabase.from("clients").select(campos).in("id", ids).eq("is_test", false);
  if (sem.error) throw new Error(`Não consegui carregar as clientes: ${sem.error.message}`);
  return (sem.data ?? []) as ClienteAcompanhamento[];
}
