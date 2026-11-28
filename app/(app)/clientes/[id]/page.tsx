import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { fetchSettings } from "@/lib/settings";
import ClienteDetailClient from "./ClienteDetailClient";
import { carregarRelacionamento } from "@/lib/carregar-relacionamento";
import { hojeLocal } from "@/lib/period";

export default async function ClienteDetailPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const supabase = createClient();

  const { data: client } = await supabase.from("clients").select("*").eq("id", params.id).single();

  if (!client) {
    notFound();
  }

  const { data: rentals } = await supabase
    .from("rentals")
    .select(
      "id, event_date, event_date_end, shots, calculated_value, payment_method, status, rescheduled, pago, equipment_id, notes, km_ida, valor_deslocamento, deslocamento_incluso_no_valor, custo_disparo_manual, equipments(name, serial_number, anvisa_registro)"
    )
    .eq("client_id", params.id)
    .order("event_date", { ascending: true });

  // A tabela da ficha continua mostrando TODAS as locações, inclusive as
  // canceladas, porque o histórico do cliente precisa delas visíveis com
  // a etiqueta de cancelada. Já os cartões de total faturado e ticket
  // médio vêm da view de contabilizáveis, que exclui cancelada e modo
  // teste. Antes os dois saíam da mesma lista, e o total somava tudo.
  const { data: billableRentals } = await supabase
    .from("rentals_contabilizaveis")
    .select("calculated_value")
    .eq("client_id", params.id);

  const billableCount = (billableRentals ?? []).length;
  const billableTotal = (billableRentals ?? []).reduce(
    (sum: number, r: any) => sum + Number(r.calculated_value),
    0
  );

  const { data: equipments } = await supabase.from("equipments").select("id, code, name").order("code");
  const settings = await fetchSettings(supabase);

  // Saldo em aberto de cada locação (valor menos taxa paga e pagamentos),
  // da mesma view que Pendências usa, para a ficha mostrar quanto falta e
  // oferecer o botão de receber.
  const idsLocacoes = (rentals ?? []).map((r: any) => r.id);
  const { data: situacoes, error: erroSituacoes } = idsLocacoes.length
    ? await supabase.from("rentals_situacao_pagamento").select("rental_id, saldo, total_pago, credito_taxa").in("rental_id", idsLocacoes)
    : { data: [] as any[], error: null };
  if (erroSituacoes) throw new Error(`Não consegui carregar os saldos: ${erroSituacoes.message}`);
  const saldoPorLocacao = new Map<string, { saldo: number; totalPago: number; creditoTaxa: number }>(
    (situacoes ?? []).map((s: any) => [s.rental_id, { saldo: Number(s.saldo), totalPago: Number(s.total_pago), creditoTaxa: Number(s.credito_taxa ?? 0) }])
  );

  // Atendimento da Agenda de cada locação, para o atalho 📅.
  const { data: eventosLocacoes } = idsLocacoes.length
    ? await supabase.from("calendar_events").select("id, rental_id").in("rental_id", idsLocacoes)
    : { data: [] as any[] };
  const eventoPorLocacao = new Map<string, string>((eventosLocacoes ?? []).map((e: any) => [e.rental_id, e.id]));

  const normalizedRentals = (rentals ?? []).map((r: any) => ({
    ...r,
    eventId: eventoPorLocacao.get(r.id) ?? null,
    saldo: saldoPorLocacao.get(r.id)?.saldo ?? 0,
    totalPago: saldoPorLocacao.get(r.id)?.totalPago ?? 0,
    creditoTaxa: saldoPorLocacao.get(r.id)?.creditoTaxa ?? 0,
    equipments: Array.isArray(r.equipments) ? (r.equipments[0] ?? null) : (r.equipments ?? null),
  }));

  // Leva Y: pré-reservas ("Agendar sem disparos") deste cliente que ainda
  // não viraram locação — ficam numa seção separada, "Próximos
  // agendamentos", porque é justamente aí que o contrato precisa poder
  // ser gerado: antes do procedimento, quando ainda não existe linha
  // nenhuma em `rentals`.
  const { data: preReservas } = await supabase
    .from("calendar_events")
    .select("id, date_start, date_end, equipment_id, taxa_status, equipments(name, serial_number, anvisa_registro)")
    .eq("client_id", params.id)
    .eq("status", "pre_reserva")
    .is("rental_id", null)
    .order("date_start", { ascending: true });

  const normalizedPreReservas = (preReservas ?? []).map((r: any) => ({
    id: r.id,
    event_date: r.date_start,
    event_date_end: r.date_end,
    equipment_id: r.equipment_id,
    taxa_status: r.taxa_status ?? null,
    equipments: Array.isArray(r.equipments) ? (r.equipments[0] ?? null) : (r.equipments ?? null),
  }));

  // Pré-reservas reagendadas não aparecem em `rentals` (ainda não têm
  // rental_id), então contamos à parte em calendar_events — só onde
  // rental_id é nulo, pra não contar de novo o que já virou locação.
  const { count: reagendadasPreReservaCount } = await supabase
    .from("calendar_events")
    .select("id", { count: "exact", head: true })
    .eq("client_id", params.id)
    .eq("rescheduled", true)
    .is("rental_id", null);

  // Item 7: quem indicou este cliente e quem ele já indicou.
  const { data: indicador } = client.indicado_por
    ? await supabase.from("clients").select("id, name").eq("id", client.indicado_por).maybeSingle()
    : { data: null };
  const { data: indicados } = await supabase
    .from("clients")
    .select("id, name")
    .eq("indicado_por", params.id)
    .eq("is_test", false)
    .order("name");

  // Classificação do Relacionamento (precisa de todos para a curva de valor).
  let relacao = null;
  try {
    relacao = (await carregarRelacionamento(supabase, hojeLocal(), settings.preferencias.relacionamento)).find((p) => p.id === params.id) ?? null;
  } catch {
    // só um selo: sem ele a ficha abre igual
  }

  return (
    <ClienteDetailClient
      relacao={relacao}
      indicador={indicador ?? null}
      indicados={indicados ?? []}
      client={client}
      rentals={normalizedRentals}
      preReservas={normalizedPreReservas}
      billableCount={billableCount}
      billableTotal={billableTotal}
      equipments={equipments ?? []}
      pricingConfig={settings.pricing}
      reservationFee={settings.reservationFee}
      reagendadasPreReservaCount={reagendadasPreReservaCount ?? 0}
    />
  );
}
