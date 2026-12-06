"use client";

// Ao marcar uma reserva (06/12/2026, pedido do dono): a cliente sai da fila
// das outras datas que tinha pedido. Se havia outras, pergunta se alguma deve
// continuar na fila de espera; o padrão é dar baixa em todas. Marcadas viram a
// anotação "Manter na fila de espera: ..." (lib/fila-datas.ts), que devolve a
// posição de antes. Montado no layout de (app).

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ListOrdered } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { avisar } from "@/components/Dialogos";
import { hojeLocal, somarDias } from "@/lib/period";
import { rotuloDataCurta } from "@/lib/datas-interesse";
import { anotacaoManterNaFila, datasNaFilaDaCliente, EVENTO_RESERVA_CRIADA, type AnotacaoFila, type ReservaFila } from "@/lib/fila-datas";

type Pergunta = { clientId: string; nome: string; datas: string[] };

export default function ManterNaFilaHost() {
  const [pergunta, setPergunta] = useState<Pergunta | null>(null);
  const [marcadas, setMarcadas] = useState<Set<string>>(new Set());
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    async function aoReservar(e: Event) {
      const d = (e as CustomEvent<{ clientId: string; nome: string; data: string; ate?: string | null }>).detail;
      if (!d?.clientId) return;
      const hoje = hojeLocal();
      const desde = `${somarDias(hoje, -180)}T00:00:00`;
      // Reservas de antes desta (a que acabou de ser criada fica de fora: 2 minutos de folga).
      const antesDe = new Date(Date.now() - 2 * 60 * 1000).toISOString();
      const supabase = createClient();
      const [an, rs] = await Promise.all([
        supabase
          .from("cliente_anotacoes")
          .select("client_id, texto, created_at, origem")
          .eq("client_id", d.clientId)
          .not("origem", "in", "(campanha,indicacao)")
          .gte("created_at", desde)
          .order("created_at")
          .limit(500),
        supabase
          .from("calendar_events")
          .select("client_id, created_at, date_start, date_end")
          .eq("client_id", d.clientId)
          .in("event_type", ["hipro_1", "hipro_2"])
          .neq("status", "cancelada")
          .gte("created_at", desde)
          .lt("created_at", antesDe),
      ]);
      if (an.error || rs.error) return;
      const fim = d.ate && d.ate > d.data ? d.ate : d.data;
      const reservadas: string[] = [];
      for (let x = d.data; x <= fim; x = somarDias(x, 1)) reservadas.push(x);
      const datas = datasNaFilaDaCliente(d.clientId, (an.data ?? []) as AnotacaoFila[], hoje, (rs.data ?? []) as ReservaFila[], reservadas);
      if (datas.length === 0) return;
      setMarcadas(new Set());
      setPergunta({ clientId: d.clientId, nome: d.nome, datas });
    }
    window.addEventListener(EVENTO_RESERVA_CRIADA, aoReservar);
    return () => window.removeEventListener(EVENTO_RESERVA_CRIADA, aoReservar);
  }, []);

  if (!pergunta || typeof document === "undefined") return null;

  async function confirmar() {
    if (!pergunta) return;
    if (marcadas.size === 0) {
      setPergunta(null);
      return;
    }
    setSalvando(true);
    const { error } = await createClient().rpc("salvar_anotacao_cliente", {
      p_client_id: pergunta.clientId,
      p_texto: anotacaoManterNaFila([...marcadas]),
      p_origem: "digitada",
    });
    setSalvando(false);
    if (error) return avisar(error.message, "erro");
    avisar(marcadas.size === 1 ? "Essa data continua na fila de espera." : "Essas datas continuam na fila de espera.");
    setPergunta(null);
  }

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setPergunta(null)}>
      <div className="w-full max-w-md rounded-t-2xl bg-white p-5 shadow-2xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <ListOrdered size={18} className="text-brand-teal-dark" />
          <h2 className="text-base font-semibold text-neutral-900">{pergunta.nome} tinha pedido outras datas</h2>
        </div>
        <p className="mt-1 text-sm text-neutral-600">
          Como ela já reservou, sai da fila destas datas. Quer manter alguma na fila de espera?
        </p>
        <div className="mt-3 space-y-2">
          {pergunta.datas.map((d) => (
            <label key={d} className="flex items-center gap-3 rounded-xl border border-neutral-200 px-3 py-2.5 text-sm">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={marcadas.has(d)}
                onChange={() =>
                  setMarcadas((m) => {
                    const n = new Set(m);
                    if (n.has(d)) n.delete(d);
                    else n.add(d);
                    return n;
                  })
                }
              />
              <span className="capitalize">{rotuloDataCurta(d)}</span>
            </label>
          ))}
        </div>
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={() => setPergunta(null)} className="flex-1 rounded-xl border border-neutral-300 py-2.5 text-sm font-medium text-neutral-700">
            Dar baixa em todas
          </button>
          <button
            type="button"
            disabled={salvando || marcadas.size === 0}
            onClick={confirmar}
            className="flex-1 rounded-xl bg-neutral-900 py-2.5 text-sm font-semibold text-white disabled:opacity-40"
          >
            {salvando ? "Salvando..." : "Manter as marcadas"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
