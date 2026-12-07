import type { SupabaseClient } from "@supabase/supabase-js";
import { buscarTodas } from "./buscar-todas";
import { somarDias } from "./period";
import { rankingDasClientes, type ClienteRanking } from "./ranking-clientes";

export interface ClienteRankingComDados extends ClienteRanking {
  nome: string;
  display_name: string | null;
  treatment: string | null;
  whatsapp: string | null;
  city: string | null;
}

/** Ranking das clientes e quem está sem alugar (Cérebro). Erro sobe: nunca vira lista vazia. */
export async function carregarRankingClientes(supabase: SupabaseClient, hoje: string): Promise<ClienteRankingComDados[]> {
  const [locacoes, lucros, saldos, cancelados, reservas] = await Promise.all([
    buscarTodas<{ id: string; client_id: string; event_date: string; pago_em: string | null; calculated_value: number | null }>((de, ate) =>
      supabase
        .from("rentals_contabilizaveis")
        .select("id, client_id, event_date, pago_em, calculated_value")
        .not("equipment_id", "is", null)
        .not("client_id", "is", null)
        .lte("event_date", hoje)
        .order("id")
        .range(de, ate)
    ),
    buscarTodas<{ rental_id: string; lucro_liquido: number | null; valor_total: number | null }>((de, ate) =>
      supabase.from("rentals_lucro").select("rental_id, lucro_liquido, valor_total").order("rental_id").range(de, ate)
    ),
    buscarTodas<{ rental_id: string; saldo: number | null }>((de, ate) =>
      supabase.from("rentals_situacao_pagamento").select("rental_id, saldo").gt("saldo", 0.5).order("rental_id").range(de, ate)
    ),
    buscarTodas<{ id: string; client_id: string; date_start: string; status: string; no_show: boolean | null }>((de, ate) =>
      supabase
        .from("calendar_events")
        .select("id, client_id, date_start, status, no_show")
        .in("event_type", ["hipro_1", "hipro_2"])
        .eq("is_test", false)
        .or("status.eq.cancelada,no_show.eq.true")
        .gte("date_start", somarDias(hoje, -365))
        .not("client_id", "is", null)
        .order("id")
        .range(de, ate)
    ),
    buscarTodas<{ id: string; client_id: string }>((de, ate) =>
      supabase
        .from("calendar_events")
        .select("id, client_id")
        .in("event_type", ["hipro_1", "hipro_2"])
        .eq("is_test", false)
        .neq("status", "cancelada")
        .gte("date_start", hoje)
        .not("client_id", "is", null)
        .order("id")
        .range(de, ate)
    ),
  ]);
  const lucroPor = new Map(lucros.map((l) => [l.rental_id, l]));
  const saldoPor = new Map(saldos.map((s) => [s.rental_id, Number(s.saldo ?? 0)]));
  const lista = rankingDasClientes(
    locacoes.map((l) => {
      const lu = lucroPor.get(l.id);
      return {
        client_id: l.client_id,
        event_date: l.event_date,
        pago_em: l.pago_em,
        lucro: Number(lu?.lucro_liquido ?? l.calculated_value ?? 0),
        faturado: Number(lu?.valor_total ?? l.calculated_value ?? 0),
        saldo: saldoPor.get(l.id) ?? 0,
      };
    }),
    cancelados.map((c) => ({ client_id: c.client_id, date_start: c.date_start })),
    new Set(reservas.map((r) => r.client_id)),
    hoje
  );
  if (!lista.length) return [];
  const clientes = await buscarTodas<{ id: string; name: string; display_name: string | null; treatment: string | null; whatsapp: string | null; city: string | null; is_test: boolean | null; stage: string | null }>((de, ate) =>
    supabase.from("clients").select("id, name, display_name, treatment, whatsapp, city, is_test, stage").order("id").range(de, ate)
  );
  const porId = new Map(clientes.filter((c) => !c.is_test && c.stage !== "desqualificado").map((c) => [c.id, c]));
  return lista
    .filter((r) => porId.has(r.client_id))
    .map((r) => {
      const c = porId.get(r.client_id)!;
      return { ...r, nome: c.name, display_name: c.display_name, treatment: c.treatment, whatsapp: c.whatsapp, city: c.city };
    });
}
