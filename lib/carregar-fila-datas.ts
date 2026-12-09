// Carga da Fila de datas (lib/fila-datas.ts), usada pela tela /agenda/fila e
// pelos avisos do Dashboard (cliente não avisada e outra pessoa querendo a
// mesma data, lib/lista-espera.ts).

import type { SupabaseClient } from "@supabase/supabase-js";
import { somarDias } from "@/lib/period";
import { buscarTodas } from "@/lib/buscar-todas";
import { agendaDoEncaixe } from "@/lib/encaixe";
import { dataAtendivel, situacaoDaData, type SituacaoData } from "@/lib/pedidos-data";
import { aplicarPrazos, filaCompleta, ofertasDasAnotacoes, type AnotacaoFila, type Oferta, type PosicaoFila, type ReservaFila } from "@/lib/fila-datas";
import { avisosDisputa, avisosListaEspera, avisosOutrasDatas, clienteAvisada, disputasParaAvisar, DIAS_PASSOU, type Disputa } from "@/lib/lista-espera";

export const JANELA_FILA_DIAS = 180;

export type ClienteFila = { id: string; name: string | null; display_name: string | null; treatment: string | null; whatsapp: string | null; city: string | null; is_test: boolean };

export type PessoaFila = PosicaoFila & {
  cliente: ClienteFila;
  ofertaEm?: string | null;
  prazoAte?: string | null;
  prazoVencido?: boolean;
  /** Pedido anotado pelo "Anotar interesse" e a cliente ainda não foi avisada de que não é reserva. */
  naoAvisada?: boolean;
  /** Quando o dono ofereceu outras datas no lugar desta (sem vaga). */
  outrasDatasEm?: string | null;
};

export interface DataNaFila {
  data: string;
  situacao: SituacaoData;
  ocupantes: string[];
  fila: PessoaFila[];
  sairam: PessoaFila[];
  /** Outra pessoa pediu depois e quem está na frente ainda não sabe. */
  disputa: Disputa | null;
}

/** Pedido feito pelo "Anotar interesse" (lib/lista-espera.ts). */
const PELO_ANOTAR = /^\s*interesse em data \(lista de espera/i;

function primeiro<T>(v: unknown): T | null {
  return ((Array.isArray(v) ? v[0] : v) ?? null) as T | null;
}

export async function carregarFilaDatas(
  supabase: SupabaseClient,
  hoje: string
): Promise<{ datas: DataNaFila[]; passadas: DataNaFila[]; equipamentos: { id: string; code: string; name: string }[] }> {
  const desde = `${somarDias(hoje, -JANELA_FILA_DIAS)}T00:00:00`;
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
  // Lê também as datas dos últimos DIAS_PASSOU dias (aviso de data que passou sem vaga).
  const { filas, sairamPorReserva } = filaCompleta(anotacoes, hoje, (reservasRes.data ?? []) as ReservaFila[], somarDias(hoje, -(DIAS_PASSOU + 1)));
  const avisosLista = avisosListaEspera(anotacoes);
  const avisosDisp = avisosDisputa(anotacoes);
  const avisosOutras = avisosOutrasDatas(anotacoes);

  const ids = [...new Set([...filas.values(), ...sairamPorReserva.values()].flat().map((p) => p.clientId))];
  const dias = [...new Set([...filas.keys(), ...sairamPorReserva.keys()])].sort();
  if (dias.length === 0) return { datas: [], passadas: [], equipamentos: [] };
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
  const clientes = new Map(((cl.data ?? []) as ClienteFila[]).map((c) => [c.id, c]));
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
  const valido = (p: PosicaoFila) => clientes.has(p.clientId) && !clientes.get(p.clientId)!.is_test;
  const datas = dias
    .map((d) => {
      const situacao = situacaoDaData(d, hoje, porHipro);
      const fila: PessoaFila[] = aplicarPrazos(d, (filas.get(d) ?? []).filter(valido), ofertas, agora).map((p) => ({
        ...p,
        cliente: clientes.get(p.clientId)!,
        naoAvisada: PELO_ANOTAR.test(p.texto) && !clienteAvisada({ clientId: p.clientId, data: d, pediuEm: p.pediuEm, ofertaEm: p.ofertaEm }, avisosLista),
        outrasDatasEm: avisosOutras.get(`${p.clientId}|${d}`) ?? null,
      }));
      const disputa = disputasParaAvisar([{ data: d, atende: dataAtendivel(situacao), fila }], avisosDisp)[0] ?? null;
      return {
        data: d,
        situacao,
        ocupantes: ocupantes.get(d) ?? [],
        fila,
        sairam: (sairamPorReserva.get(d) ?? []).filter(valido).map((p) => ({ ...p, cliente: clientes.get(p.clientId)! })),
        disputa,
      };
    })
    .filter((d) => d.fila.length > 0 || d.sairam.length > 0);
  return {
    datas: datas.filter((d) => d.data > hoje),
    passadas: datas.filter((d) => d.data < hoje && d.fila.length > 0),
    equipamentos: (eq.data ?? []) as { id: string; code: string; name: string }[],
  };
}
