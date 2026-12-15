// Carrega os prazos de 24 horas que estão acabando ou venceram (fila de datas e
// pré-reservas com taxa pendente). Usado pela Fila de datas e pelo Dashboard.

import type { SupabaseClient } from "@supabase/supabase-js";
import { somarDias } from "./period";
import { semOfertasDesistidas } from "./tirar-da-fila";
import { ofertasDasAnotacoes, prazosParaAvisar, type AnotacaoFila, type Oferta, type PrazoParaAvisar } from "./fila-datas";

export type ClientePrazo = { id: string; name: string | null; display_name: string | null; treatment: string | null; whatsapp: string | null };
export type PrazoComCliente = PrazoParaAvisar & { cliente: ClientePrazo | null };

export async function carregarPrazos(supabase: SupabaseClient, hoje: string): Promise<PrazoComCliente[]> {
  const desde = `${somarDias(hoje, -7)}T00:00:00`;
  const [an, ev, pd] = await Promise.all([
    supabase
      .from("cliente_anotacoes")
      .select("client_id, texto, created_at, origem")
      .or("texto.ilike.Avisei que o dia%,texto.ilike.Prorroguei o prazo do dia%,texto.ilike.%desisti%")
      .gte("created_at", desde)
      .limit(1000),
    supabase
      .from("calendar_events")
      .select("id, client_id, date_start, created_at, status, taxa_status, rental_id, confirmed")
      .in("event_type", ["hipro_1", "hipro_2"])
      .neq("status", "cancelada")
      .eq("is_test", false)
      .not("client_id", "is", null)
      .gte("created_at", desde)
      .limit(1000),
    // Resposta "está livre" dada em Pedidos de data (sem o SQL dos pedidos, vem erro e é ignorada).
    supabase
      .from("pedidos_data")
      .select("client_id, datas, respondido_em")
      .eq("status", "respondido")
      .eq("resposta", "disponivel")
      .gte("respondido_em", desde)
      .limit(500),
  ]);
  if (an.error) throw new Error(`Não consegui ler os prazos: ${an.error.message}`);
  if (ev.error) throw new Error(`Não consegui ler as reservas: ${ev.error.message}`);
  const eventos = (ev.data ?? []) as { id: string; client_id: string; date_start: string; created_at: string; status: string; taxa_status: string | null; rental_id: string | null; confirmed: boolean | null }[];
  const ofertas: Oferta[] = ofertasDasAnotacoes((an.data ?? []) as AnotacaoFila[]);
  if (!pd.error) {
    for (const p of (pd.data ?? []) as { client_id: string; datas: string[]; respondido_em: string }[]) {
      for (const d of p.datas) ofertas.push({ client_id: p.client_id, data: d, em: p.respondido_em, tipo: "oferta" });
    }
  }
  const prazos = prazosParaAvisar({
    // Quem desistiu da data depois de avisada (Tirar da fila) não tem mais prazo.
    ofertas: semOfertasDesistidas(ofertas, (an.data ?? []) as AnotacaoFila[]),
    preReservas: eventos.filter((e) => e.status === "pre_reserva" && e.taxa_status === "pendente" && !e.rental_id && !e.confirmed),
    reservas: eventos,
    agora: new Date().toISOString(),
    hoje,
  });
  if (prazos.length === 0) return [];
  const ids = [...new Set(prazos.map((p) => p.clientId))];
  const { data: cl, error } = await supabase.from("clients").select("id, name, display_name, treatment, whatsapp, is_test").in("id", ids);
  if (error) throw new Error(`Não consegui ler as clientes dos prazos: ${error.message}`);
  const mapa = new Map(((cl ?? []) as (ClientePrazo & { is_test: boolean })[]).map((c) => [c.id, c]));
  return prazos.filter((p) => !mapa.get(p.clientId)?.is_test).map((p) => ({ ...p, cliente: mapa.get(p.clientId) ?? null }));
}
