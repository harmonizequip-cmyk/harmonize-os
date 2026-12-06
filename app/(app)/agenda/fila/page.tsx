import { ListOrdered } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { hojeLocal, somarDias } from "@/lib/period";
import { buscarTodas } from "@/lib/buscar-todas";
import { agendaDoEncaixe } from "@/lib/encaixe";
import { situacaoDaData, type SituacaoData } from "@/lib/pedidos-data";
import { aplicarPrazos, filaCompleta, ofertasDasAnotacoes, type AnotacaoFila, type Oferta, type ReservaFila } from "@/lib/fila-datas";
import HeroTela from "@/components/ui/HeroTela";
import { carregarPrazos, type PrazoComCliente } from "@/lib/carregar-prazos";
import FilaDatasClient, { type DataNaFila } from "./FilaDatasClient";

// Fila de datas (06/12/2026, pedido do dono): cada data pedida pelas clientes,
// com quem pediu em ordem de chegada. Quem pediu primeiro tem a preferência.
// Quem marcou uma reserva sai das filas das outras datas (lib/fila-datas.ts).
export const dynamic = "force-dynamic";

const JANELA_DIAS = 180;

type Cli = { id: string; name: string | null; display_name: string | null; treatment: string | null; whatsapp: string | null; city: string | null; is_test: boolean };

function primeiro<T>(v: unknown): T | null {
  return ((Array.isArray(v) ? v[0] : v) ?? null) as T | null;
}

export default async function FilaDatasPage() {
  const hoje = hojeLocal();
  const desde = `${somarDias(hoje, -JANELA_DIAS)}T00:00:00`;
  const supabase = createClient();
  let erro: string | null = null;
  let datas: DataNaFila[] = [];
  let equipamentos: { id: string; code: string; name: string }[] = [];
  let prazos: PrazoComCliente[] = [];

  try {
    const [anotacoes, reservasRes] = await Promise.all([
      buscarTodas<AnotacaoFila>((a, b) =>
        supabase
          .from("cliente_anotacoes")
          .select("client_id, texto, created_at, origem")
          .not("origem", "in", "(campanha,indicacao)")
          .gte("created_at", desde)
          .order("created_at")
          .order("id")
          .range(a, b)
      ),
      supabase
        .from("calendar_events")
        .select("client_id, created_at, date_start, date_end")
        .in("event_type", ["hipro_1", "hipro_2"])
        .neq("status", "cancelada")
        .eq("is_test", false)
        .not("client_id", "is", null)
        .gte("created_at", desde)
        .limit(3000),
    ]);
    if (reservasRes.error) throw new Error(`Não consegui ler as reservas: ${reservasRes.error.message}`);
    // Ofertas ("data livre") feitas pela fila (anotação) ou pela resposta "está livre" dos pedidos do portal.
    const ofertas: Oferta[] = ofertasDasAnotacoes(anotacoes);
    const pedidosLivres = await supabase
      .from("pedidos_data")
      .select("client_id, datas, respondido_em")
      .eq("status", "respondido")
      .eq("resposta", "disponivel")
      .gte("respondido_em", desde);
    for (const p of (pedidosLivres.data ?? []) as { client_id: string; datas: string[]; respondido_em: string }[]) {
      for (const d of p.datas) ofertas.push({ client_id: p.client_id, data: d, em: p.respondido_em, tipo: "oferta" });
    }
    const agora = new Date().toISOString();
    const { filas, sairamPorReserva } = filaCompleta(anotacoes, hoje, (reservasRes.data ?? []) as ReservaFila[]);

    const ids = [...new Set([...filas.values(), ...sairamPorReserva.values()].flat().map((p) => p.clientId))];
    const dias = [...new Set([...filas.keys(), ...sairamPorReserva.keys()])].sort();
    if (dias.length) {
      const ate = dias[dias.length - 1];
      const [cl, ev, bl, eq] = await Promise.all([
        supabase.from("clients").select("id, name, display_name, treatment, whatsapp, city, is_test").in("id", ids),
        supabase
          .from("calendar_events")
          .select("date_start, date_end, event_type, client_id, clients(name, display_name)")
          .neq("status", "cancelada")
          .eq("is_test", false)
          .in("event_type", ["hipro_1", "hipro_2"])
          .gte("date_start", somarDias(hoje, -62))
          .lte("date_start", ate),
        supabase.from("bloqueios_equipamento").select("data_inicio, data_fim").lte("data_inicio", ate).gte("data_fim", hoje),
        supabase.from("equipments").select("id, code, name").in("code", ["hipro_1", "hipro_2"]).order("code"),
      ]);
      const falha = cl.error ?? ev.error ?? bl.error;
      if (falha) throw new Error(`Não consegui carregar a agenda: ${falha.message}`);
      equipamentos = (eq.data ?? []) as typeof equipamentos;
      const clientes = new Map(((cl.data ?? []) as Cli[]).map((c) => [c.id, c]));
      const eventos = (ev.data ?? []) as { date_start: string; date_end: string | null; event_type: string; client_id: string | null; clients?: unknown }[];
      const porHipro = agendaDoEncaixe(eventos as any[], bl.data ?? [], hoje).porHipro;
      const ocupantes = new Map<string, string[]>();
      for (const e of eventos) {
        const c = primeiro<{ name: string | null; display_name: string | null }>(e.clients);
        const fim = e.date_end && e.date_end > e.date_start ? e.date_end : e.date_start;
        for (let d = e.date_start; d <= fim; d = somarDias(d, 1)) {
          if (!dias.includes(d)) continue;
          ocupantes.set(d, [...(ocupantes.get(d) ?? []), `${e.event_type === "hipro_1" ? "HIPRO 1" : "HIPRO 2"}: ${c?.display_name || c?.name || "sem cliente"}`]);
        }
      }
      datas = dias.map((d) => ({
        data: d,
        situacao: situacaoDaData(d, hoje, porHipro) as SituacaoData,
        ocupantes: ocupantes.get(d) ?? [],
        fila: aplicarPrazos(
          d,
          (filas.get(d) ?? []).filter((p) => clientes.has(p.clientId) && !clientes.get(p.clientId)!.is_test),
          ofertas,
          agora
        ).map((p) => ({ ...p, cliente: clientes.get(p.clientId)! })),
        sairam: (sairamPorReserva.get(d) ?? [])
          .filter((p) => clientes.has(p.clientId) && !clientes.get(p.clientId)!.is_test)
          .map((p) => ({ ...p, cliente: clientes.get(p.clientId)! })),
      })).filter((d) => d.fila.length > 0 || d.sairam.length > 0);
    }
    prazos = await carregarPrazos(supabase, hoje);
  } catch (e) {
    erro = e instanceof Error ? e.message : String(e);
  }

  const comFila = datas.filter((d) => d.fila.length > 0);
  const pessoas = new Set(datas.flatMap((d) => d.fila.map((p) => p.clientId))).size;
  const disputadas = datas.filter((d) => d.fila.length > 1).length;

  return (
    <div className="space-y-4">
      <HeroTela
        etiqueta="Agenda"
        rotulo="Fila de datas"
        valor={comFila.length === 0 ? "Nenhuma data pedida" : `${comFila.length} ${comFila.length === 1 ? "data pedida" : "datas pedidas"}`}
        apoio="Quem pediu primeiro tem a preferência. Avisada que a data está livre, tem 24 horas para pagar a taxa (você pode prorrogar ou combinar outro prazo); se não pagar, a vez passa para a próxima. Quem reservou sai das outras datas."
        tom={comFila.length > 0 ? "alerta" : "ok"}
        chips={[
          { texto: `${pessoas} ${pessoas === 1 ? "pessoa" : "pessoas"} esperando`, icone: ListOrdered },
          ...(disputadas > 0 ? [{ texto: `${disputadas} com mais de uma pessoa`, icone: ListOrdered }] : []),
        ]}
      />
      <FilaDatasClient prazos={prazos} datas={datas} equipamentos={equipamentos} erro={erro} hoje={hoje} />
    </div>
  );
}
