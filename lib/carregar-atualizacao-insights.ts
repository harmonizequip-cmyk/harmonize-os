import type { SupabaseClient } from "@supabase/supabase-js";
import {
  atualizacaoDoInsight,
  type AtualizacaoInsight,
  type ConversaDepois,
  type EventoDepois,
  type PagamentoDepois,
} from "./insights-atualizacao";

/** Para cada insight aberto: o que aconteceu com as clientes dele desde que foi gerado. */
export async function carregarAtualizacaoInsights(
  supabase: SupabaseClient,
  abertos: { id: string; created_at: string; client_ids: string[] | null }[],
  hoje: string
): Promise<Map<string, AtualizacaoInsight>> {
  const mapa = new Map<string, AtualizacaoInsight>();
  if (!abertos.length) return mapa;
  const ids = Array.from(new Set(abertos.flatMap((i) => i.client_ids ?? [])));
  let eventos: EventoDepois[] = [];
  let conversas: ConversaDepois[] = [];
  let pagamentos: PagamentoDepois[] = [];
  if (ids.length) {
    const desde = abertos.map((i) => i.created_at).sort()[0];
    const [ev, cv, pg] = await Promise.all([
      supabase.from("calendar_events").select("client_id, created_at, date_start, status, event_type, is_test").in("client_id", ids).gte("created_at", desde).limit(3000),
      supabase.from("conversas_registro").select("client_id, created_at").in("client_id", ids).gte("created_at", desde).limit(3000),
      supabase.from("rental_payments").select("created_at, valor, is_test, rentals!inner(client_id)").in("rentals.client_id", ids).gte("created_at", desde).limit(3000),
    ]);
    if (ev.error) throw new Error(ev.error.message);
    eventos = (ev.data ?? []) as EventoDepois[];
    conversas = cv.error ? [] : ((cv.data ?? []) as ConversaDepois[]);
    pagamentos = (pg.data ?? [])
      .filter((p) => !(p as { is_test?: boolean }).is_test)
      .map((p) => {
        const r = (p as unknown as { rentals: { client_id: string } | { client_id: string }[] }).rentals;
        return { client_id: Array.isArray(r) ? r[0]?.client_id : r?.client_id, created_at: p.created_at as string, valor: Number(p.valor) };
      })
      .filter((p): p is PagamentoDepois => !!p.client_id);
  }
  for (const i of abertos) mapa.set(i.id, atualizacaoDoInsight({ created_at: i.created_at, client_ids: i.client_ids ?? [] }, hoje, eventos, conversas, pagamentos));
  return mapa;
}
