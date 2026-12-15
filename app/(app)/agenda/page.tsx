import { createClient } from "@/lib/supabase/server";
import { fetchSettings } from "@/lib/settings";
import { buscarTodas } from "@/lib/buscar-todas";
import AgendaClient from "./AgendaClient";
import type { SaldoCredito } from "@/lib/creditos";
import { comLocalDaReserva } from "@/lib/enderecos-cliente";
import { hojeLocal } from "@/lib/period";
import { carregarFilaDatas } from "@/lib/carregar-fila-datas";
import { interessadosPorDia, type InteressadoDia } from "@/lib/tirar-da-fila";

export default async function AgendaPage() {
  const supabase = createClient();

  // Consultas independentes em paralelo. Os atendimentos vêm em páginas: o Supabase corta em
  // 1000 linhas e, em ordem crescente, os futuros seriam os cortados (dia livre falso).
  const [events, clients, equipmentsRes, settings, bloqueiosRes] = await Promise.all([
    buscarTodas<any>((de, ate) =>
      supabase
        .from("calendar_events")
        .select(
          "id, event_type, title, date_start, date_end, status, confirmed, value, client_id, equipment_id, clients(name, whatsapp, treatment, display_name, city, state, address), rental_id, notes, taxa_status, confirmation_message_sent_at, is_mentoria, created_at, contagem_inicial, contagem_inicial_em, local_atendimento, time_start, time_end"
        )
        .neq("status", "cancelada")
        .order("date_start", { ascending: true })
        .order("id")
        .range(de, ate)
    ),
    buscarTodas<any>((de, ate) =>
      supabase.from("clients").select("id, name, city, whatsapp").order("name").order("id").range(de, ate)
    ),
    supabase.from("equipments").select("id, code, name").order("code"),
    fetchSettings(supabase),
    // Períodos em que um HIPRO não aceita reserva (manutenção, recesso...).
    supabase
      .from("bloqueios_equipamento")
      .select("id, equipment_id, tipo, motivo, data_inicio, data_fim, equipments(name)")
      .order("data_inicio"),
  ]);
  // Agenda pela metade mostraria dia ocupado como livre: melhor a tela de erro.
  if (equipmentsRes.error) throw new Error(`Não consegui carregar os equipamentos: ${equipmentsRes.error.message}`);
  if (bloqueiosRes.error) throw new Error(`Não consegui carregar os bloqueios da agenda: ${bloqueiosRes.error.message}`);
  const equipments = equipmentsRes.data;
  const bloqueios = bloqueiosRes.data;

  // Reserva com local próprio (cliente com mais de um endereço): o cartão mostra
  // a cidade daquele local e o Waze leva ao endereço dele.
  const normalizedEvents = events.map((e: any) =>
    comLocalDaReserva({
      ...e,
      clients: Array.isArray(e.clients) ? (e.clients[0] ?? null) : (e.clients ?? null),
    })
  );

  // Crédito da cliente: só para reservas ainda sem disparos.
  const idsComReserva = Array.from(
    new Set(normalizedEvents.filter((e: any) => !e.rental_id && e.client_id).map((e: any) => e.client_id as string))
  );
  const { data: saldos, error: erroSaldos } = idsComReserva.length
    ? await supabase
        .from("creditos_saldo")
        .select("client_id, disparos_disponiveis, disparos_aguardando, valor_disponivel")
        .in("client_id", idsComReserva)
    : { data: [] as any[], error: null };
  if (erroSaldos) throw new Error(`Não consegui carregar os créditos das clientes: ${erroSaldos.message}`);
  const creditos: Record<string, SaldoCredito> = {};
  for (const s of saldos ?? []) {
    creditos[s.client_id] = {
      client_id: s.client_id,
      disparos_disponiveis: Number(s.disparos_disponiveis ?? 0),
      disparos_aguardando: Number(s.disparos_aguardando ?? 0),
      valor_disponivel: Number(s.valor_disponivel ?? 0),
    };
  }

  // Cliente avisou pelo portal que pagou a taxa (05/12/2026). Consulta à parte:
  // sem o SQL, a coluna não existe e só não aparece o selo.
  const { data: comprovantes } = await supabase
    .from("calendar_events")
    .select("id, taxa_comprovante_em")
    .eq("taxa_status", "pendente")
    .not("taxa_comprovante_em", "is", null);
  const taxaAvisada: Record<string, string> = {};
  for (const c of (comprovantes ?? []) as { id: string; taxa_comprovante_em: string }[]) taxaAvisada[c.id] = c.taxa_comprovante_em;

  // Quem tem interesse em cada data (fila de datas, 15/12/2026, pedido do dono).
  // Falhar aqui não derruba a Agenda: só não mostra as interessadas e avisa.
  let interessados: Record<string, InteressadoDia[]> = {};
  let erroInteressados: string | null = null;
  try {
    const fila = await carregarFilaDatas(supabase, hojeLocal());
    interessados = interessadosPorDia(fila.datas);
  } catch (e) {
    erroInteressados = e instanceof Error ? e.message : String(e);
  }

  return (
    <AgendaClient
      interessados={interessados}
      erroInteressados={erroInteressados}
      creditos={creditos}
      taxaAvisada={taxaAvisada}
      initialEvents={normalizedEvents}
      clients={clients}
      equipments={equipments ?? []}
      pricingConfig={settings.pricing}
      reservationFee={settings.reservationFee}
      mentoriaPricing={settings.mentoriaPricing}
      diasTaxa={settings.diasCobrancaTaxa}
      bloqueios={(bloqueios ?? []).map((b: any) => ({
        id: b.id,
        equipamento: (Array.isArray(b.equipments) ? b.equipments[0]?.name : b.equipments?.name) ?? "HIPRO",
        tipo: b.tipo,
        motivo: b.motivo,
        data_inicio: b.data_inicio,
        data_fim: b.data_fim,
      }))}
    />
  );
}
