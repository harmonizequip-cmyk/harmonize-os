import type { SupabaseClient } from "@supabase/supabase-js";
import { buscarTodas } from "./buscar-todas";
import { saudeDasClientes, type LocacaoSaude, type SaudeCliente } from "./saude-clientes";

export interface SaudeComCliente extends SaudeCliente {
  nome: string;
  display_name: string | null;
  treatment: string | null;
  whatsapp: string | null;
  city: string | null;
}

/** Saúde do consultório de cada cliente (Cérebro). Erro sobe: nunca vira lista vazia. */
export async function carregarSaudeClientes(supabase: SupabaseClient, hoje: string): Promise<SaudeComCliente[]> {
  const [locacoes, saldos, reservas] = await Promise.all([
    buscarTodas<{ id: string; client_id: string; event_date: string; shots: number | null; pago_em: string | null }>((de, ate) =>
      supabase
        .from("rentals_contabilizaveis")
        .select("id, client_id, event_date, shots, pago_em")
        .not("equipment_id", "is", null)
        .not("client_id", "is", null)
        .order("id")
        .range(de, ate)
    ),
    buscarTodas<{ rental_id: string; saldo: number | null }>((de, ate) =>
      supabase.from("rentals_situacao_pagamento").select("rental_id, saldo").gt("saldo", 0.5).order("rental_id").range(de, ate)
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
  const saldoPorLocacao = new Map(saldos.map((s) => [s.rental_id, Number(s.saldo ?? 0)]));
  const entrada: LocacaoSaude[] = locacoes.map((l) => ({
    client_id: l.client_id,
    event_date: l.event_date,
    shots: l.shots,
    pago_em: l.pago_em,
    saldo: saldoPorLocacao.get(l.id) ?? 0,
  }));
  const lista = saudeDasClientes(entrada, new Set(reservas.map((r) => r.client_id)), hoje);
  if (!lista.length) return [];
  const { data: clientes, error } = await supabase
    .from("clients")
    .select("id, name, display_name, treatment, whatsapp, city, is_test")
    .in("id", lista.map((s) => s.client_id));
  if (error) throw new Error(`Não consegui carregar as clientes: ${error.message}`);
  const porId = new Map((clientes ?? []).filter((c) => !c.is_test).map((c) => [c.id, c]));
  return lista
    .filter((s) => porId.has(s.client_id))
    .map((s) => {
      const c = porId.get(s.client_id)!;
      return { ...s, nome: c.name, display_name: c.display_name, treatment: c.treatment, whatsapp: c.whatsapp, city: c.city };
    });
}
