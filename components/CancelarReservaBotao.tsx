"use client";

// Atalho "Cancelar reserva" no cartão da Agenda (pedido do dono, 15/12/2026:
// cancelar sem precisar abrir o atendimento). Mesma regra da janela do
// atendimento: cancelar_agendamento com motivo opcional e no-show; taxa já
// paga fica como perdida. Depois, se a data é futura, oferece "Ver quem encaixar".

import { useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { XCircle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { confirmar } from "@/components/Dialogos";
import { useSomenteLeitura } from "@/components/SomenteLeitura";
import { usePreferencias } from "@/lib/usar-preferencias";
import { formatDate } from "@/lib/format";
import { hojeLocal } from "@/lib/period";

export default function CancelarReservaBotao({
  eventId,
  data,
  titulo,
  taxaPaga,
}: {
  eventId: string;
  data: string;
  titulo: string;
  taxaPaga: boolean;
}) {
  const somenteLeitura = useSomenteLeitura();
  const router = useRouter();
  const preferencias = usePreferencias();
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [noShow, setNoShow] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  if (somenteLeitura) return null;

  async function cancelar() {
    setSalvando(true);
    setErro(null);
    const { error } = await createClient().rpc("cancelar_agendamento", {
      p_event_id: eventId,
      p_motivo: motivo.trim() || null,
      p_no_show: noShow,
    });
    setSalvando(false);
    if (error) {
      setErro(error.message || "Não foi possível cancelar. Tente de novo.");
      return;
    }
    setAberto(false);
    router.refresh();
    if (preferencias.encaixe.perguntarAoCancelar && data > hojeLocal()) {
      const ok = await confirmar({
        titulo: "Data liberada",
        texto: `${formatDate(data)} ficou livre. Quer ver quem está perto de onde você vai estar para encaixar nessa data?`,
        confirmar: "Ver quem encaixar",
        cancelar: "Agora não",
      });
      if (ok) router.push(`/agenda/encaixe?data=${data}`);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={(ev) => {
          ev.stopPropagation();
          setAberto(true);
        }}
        className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-200 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
      >
        <XCircle size={14} /> Cancelar reserva
      </button>
      {aberto &&
        createPortal(
          <div
            className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 p-3 sm:items-center"
            onClick={() => !salvando && setAberto(false)}
          >
            <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-xl" onClick={(ev) => ev.stopPropagation()}>
              <p className="text-base font-bold text-neutral-900">Cancelar reserva</p>
              <p className="mt-0.5 text-sm text-neutral-600">
                {titulo} · {formatDate(data)}
              </p>
              {taxaPaga && (
                <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-200">
                  A taxa de reserva já foi paga: ao cancelar, ela fica como perdida (o dinheiro continua no caixa). Se a vaga vai para
                  outra cliente, use &quot;Ceder a vaga&quot; dentro do atendimento.
                </p>
              )}
              <label className="mb-1 mt-3 block text-xs font-medium text-neutral-600">Motivo (opcional)</label>
              <textarea
                value={motivo}
                onChange={(ev) => setMotivo(ev.target.value)}
                rows={2}
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
                placeholder="Ex.: filho doente, remarcar depois"
              />
              <label className="mt-2 flex items-center gap-2 text-xs text-neutral-600">
                <input type="checkbox" checked={noShow} onChange={(ev) => setNoShow(ev.target.checked)} />
                A cliente não compareceu (no-show)
              </label>
              {erro && <p className="mt-2 text-sm text-rose-600">{erro}</p>}
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  disabled={salvando}
                  onClick={() => setAberto(false)}
                  className="flex-1 rounded-xl border border-neutral-300 py-2.5 text-sm font-medium text-neutral-700"
                >
                  Voltar
                </button>
                <button
                  type="button"
                  disabled={salvando}
                  onClick={cancelar}
                  className="flex-1 rounded-xl bg-rose-600 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
                >
                  {salvando ? "Cancelando..." : "Cancelar reserva"}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
