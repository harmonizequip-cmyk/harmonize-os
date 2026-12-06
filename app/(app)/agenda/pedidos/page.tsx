import Link from "next/link";
import { CalendarHeart } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { hojeLocal, somarDias } from "@/lib/period";
import { agendaDoEncaixe } from "@/lib/encaixe";
import { situacaoDaData, type PedidoData, type SituacaoData } from "@/lib/pedidos-data";
import HeroTela from "@/components/ui/HeroTela";
import PedidosDataClient, { type PedidoTela } from "./PedidosDataClient";

// Pedidos de data feitos pelas clientes no portal ("Quero alugar", 05/12/2026).
// Para cada data: se os dois HIPROs estão livres, só um, ocupada (com quem) ou
// bloqueada. O dono reserva daqui e responde no WhatsApp.
export const dynamic = "force-dynamic";

type ClienteDoPedido = { id: string; name: string | null; display_name: string | null; treatment: string | null; whatsapp: string | null; city: string | null; state: string | null };

function primeiro<T>(v: unknown): T | null {
  return ((Array.isArray(v) ? v[0] : v) ?? null) as T | null;
}

export default async function PedidosDataPage(props: { searchParams: Promise<{ pedido?: string }> }) {
  const sp = await props.searchParams;
  const hoje = hojeLocal();
  const supabase = createClient();
  const { data, error } = await supabase
    .from("pedidos_data")
    .select("id, client_id, datas, observacao, status, resposta, created_at, respondido_em, clients(id, name, display_name, treatment, whatsapp, city, state)")
    .or(`status.eq.aberto,created_at.gte.${somarDias(hoje, -45)}`)
    .order("created_at", { ascending: false })
    .limit(200);

  const faltaSql = !!error && /pedidos_data|does not exist|schema cache/i.test(error.message);
  let erro: string | null = error ? (faltaSql ? "Falta rodar o SQL dos pedidos de data." : `Não consegui carregar os pedidos: ${error.message}`) : null;
  const linhas = (data ?? []) as (PedidoData & { clients?: unknown })[];

  // Agenda das datas pedidas (de hoje até a última).
  const todas = linhas.flatMap((p) => p.datas).filter((d) => d > hoje);
  const ate = todas.length ? todas.reduce((a, b) => (a > b ? a : b)) : hoje;
  const ocupantes = new Map<string, string[]>();
  let porHipro = { hipro_1: new Set<string>(), hipro_2: new Set<string>(), bloqueados: new Set<string>() };
  let equipamentos: { id: string; code: string; name: string }[] = [];
  if (!erro && todas.length) {
    const [ev, bl, eq] = await Promise.all([
      supabase
        .from("calendar_events")
        .select("date_start, date_end, event_type, clients(name, display_name)")
        .neq("status", "cancelada")
        .eq("is_test", false)
        .in("event_type", ["hipro_1", "hipro_2"])
        .gte("date_start", somarDias(hoje, -62))
        .lte("date_start", ate),
      supabase.from("bloqueios_equipamento").select("data_inicio, data_fim").lte("data_inicio", ate).gte("data_fim", hoje),
      supabase.from("equipments").select("id, code, name").in("code", ["hipro_1", "hipro_2"]).order("code"),
    ]);
    if (ev.error || bl.error) erro = `Não consegui carregar a agenda: ${(ev.error ?? bl.error)!.message}`;
    else {
      porHipro = agendaDoEncaixe((ev.data ?? []) as any[], bl.data ?? [], hoje).porHipro;
      for (const e of (ev.data ?? []) as { date_start: string; date_end: string | null; event_type: string; clients?: unknown }[]) {
        const cli = primeiro<{ name: string | null; display_name: string | null }>(e.clients);
        const nome = cli?.display_name || cli?.name || "sem cliente";
        const fim = e.date_end && e.date_end > e.date_start ? e.date_end : e.date_start;
        for (let d = e.date_start; d <= fim; d = somarDias(d, 1)) {
          if (!todas.includes(d)) continue;
          ocupantes.set(d, [...(ocupantes.get(d) ?? []), `${e.event_type === "hipro_1" ? "HIPRO 1" : "HIPRO 2"}: ${nome}`]);
        }
      }
    }
    equipamentos = (eq.data ?? []) as typeof equipamentos;
  }

  const pedidos: PedidoTela[] = linhas.map((p) => ({
    ...p,
    cliente: primeiro<ClienteDoPedido>(p.clients),
    clients: undefined,
    dias: [...p.datas].sort().map((d) => ({
      data: d,
      situacao: situacaoDaData(d, hoje, porHipro) as SituacaoData,
      ocupantes: ocupantes.get(d) ?? [],
    })),
  })) as PedidoTela[];
  const abertos = pedidos.filter((p) => p.status === "aberto").length;

  return (
    <div className="space-y-4">
      <HeroTela
        etiqueta="Agenda · portal"
        rotulo="Pedidos de data das clientes"
        valor={abertos === 0 ? "Nenhum esperando" : `${abertos} esperando resposta`}
        apoio="A cliente marca as datas no portal (Quero alugar). Veja se está livre, reserve e responda no WhatsApp."
        tom={abertos > 0 ? "alerta" : "ok"}
        chips={[{ texto: "Ela não vê a agenda", icone: CalendarHeart }]}
      >
        <Link href="/agenda/fila" className="rounded-lg border border-white/30 bg-white/10 px-3 py-1.5 text-xs font-medium text-white">
          Ver a fila por data
        </Link>
      </HeroTela>
      <PedidosDataClient pedidos={pedidos} equipamentos={equipamentos} erro={erro} destaque={sp.pedido ?? null} />
    </div>
  );
}
