"use client";

// Ações do prazo de 24 horas para decidir a data (pedido do dono, 06/12/2026):
// lembrar no WhatsApp, prorrogar por mais 24 horas ou combinar um prazo (dia e
// hora). Prorrogar e combinar viram anotação da cliente (fica documentado).
// Regras em lib/fila-datas.ts.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, MessageCircle, TimerReset } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { avisar } from "@/components/Dialogos";
import { useSomenteLeitura } from "@/components/SomenteLeitura";
import { buildWhatsAppLink } from "@/lib/format";
import { saudacaoCurta } from "@/lib/saudacao";
import { hojeLocal, somarDias } from "@/lib/period";
import { anotacaoPrazoCombinado, anotacaoProrrogacao, isoBrasilia, mensagemLembretePrazo, PRAZO_HORAS } from "@/lib/fila-datas";

export default function AcoesPrazo({
  clienteId,
  cliente,
  data,
  prazoAte,
  vencido,
}: {
  clienteId: string;
  cliente: { name: string | null; display_name: string | null; treatment: string | null; whatsapp: string | null } | null;
  data: string;
  prazoAte: string;
  vencido: boolean;
}) {
  const router = useRouter();
  const somenteLeitura = useSomenteLeitura();
  const [combinando, setCombinando] = useState(false);
  const [dia, setDia] = useState(() => somarDias(hojeLocal(), 2));
  const [hora, setHora] = useState("18:00");
  const [salvando, setSalvando] = useState(false);

  const wa = cliente
    ? buildWhatsAppLink(cliente.whatsapp, mensagemLembretePrazo(saudacaoCurta({ name: cliente.name, treatment: cliente.treatment, displayName: cliente.display_name }), data, prazoAte, vencido))
    : null;

  async function anotar(texto: string, ok: string) {
    setSalvando(true);
    const { error } = await createClient().rpc("salvar_anotacao_cliente", { p_client_id: clienteId, p_texto: texto, p_origem: "digitada" });
    setSalvando(false);
    if (error) return avisar(error.message, "erro");
    avisar(ok);
    setCombinando(false);
    router.refresh();
  }

  function combinar() {
    if (!dia || !/^\d{2}:\d{2}$/.test(hora)) return avisar("Escolha o dia e a hora.", "erro");
    if (new Date(isoBrasilia(dia, hora)) <= new Date()) return avisar("O prazo precisa ser depois de agora.", "erro");
    anotar(anotacaoPrazoCombinado(data, dia, hora), "Prazo combinado anotado na ficha da cliente.");
  }

  if (somenteLeitura) return null;

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap gap-2">
        {wa && (
          <a
            href={wa}
            target="_blank"
            rel="noopener noreferrer"
            data-conversa-cliente={clienteId}
            data-conversa-nome={cliente?.display_name || cliente?.name || ""}
            data-conversa-origem="agenda"
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-brand-teal px-2 py-2 text-xs font-semibold text-brand-teal"
          >
            <MessageCircle size={14} /> {vencido ? "Perguntar se fica" : "Lembrar do prazo"}
          </a>
        )}
        <button
          type="button"
          disabled={salvando}
          onClick={() => anotar(anotacaoProrrogacao(data), `Prazo prorrogado por mais ${PRAZO_HORAS} horas.`)}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-neutral-300 px-2 py-2 text-xs font-semibold text-neutral-700 disabled:opacity-50"
        >
          <TimerReset size={14} /> Prorrogar +{PRAZO_HORAS} h
        </button>
        <button
          type="button"
          onClick={() => setCombinando((v) => !v)}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-neutral-300 px-2 py-2 text-xs font-semibold text-neutral-700"
        >
          <CalendarClock size={14} /> Combinar prazo
        </button>
      </div>
      {combinando && (
        <div className="space-y-2 rounded-xl border border-neutral-200 bg-white p-3">
          <p className="text-xs font-semibold text-neutral-700">Até quando ela vai confirmar?</p>
          <div className="flex gap-2">
            <input type="date" value={dia} min={hojeLocal()} onChange={(e) => setDia(e.target.value)} className="min-w-0 flex-1 rounded-lg border border-neutral-300 px-3 py-2 text-base" />
            <input type="time" value={hora} onChange={(e) => setHora(e.target.value)} className="w-28 rounded-lg border border-neutral-300 px-3 py-2 text-base" />
          </div>
          <button type="button" disabled={salvando} onClick={combinar} className="w-full rounded-lg bg-neutral-900 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {salvando ? "Salvando..." : "Salvar prazo combinado"}
          </button>
        </div>
      )}
    </div>
  );
}
