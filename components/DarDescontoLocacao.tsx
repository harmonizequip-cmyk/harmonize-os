"use client";

// Desconto numa locação já finalizada que ainda tem saldo (06/12/2026, pedido
// do dono). Baixa o valor da locação por update_rental (que registra a
// movimentação com valor antigo e novo e recalcula o "pago") e escreve o
// desconto nas observações. Regras em lib/desconto-locacao.ts.

import { useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { BadgePercent, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { avisar } from "@/components/Dialogos";
import { useSomenteLeitura } from "@/components/SomenteLeitura";
import { formatCurrency, formatDate } from "@/lib/format";
import { hojeLocal } from "@/lib/period";
import { EVENTO_PENDENCIAS } from "@/components/SinoAvisos";
import {
  descontoMaximo,
  lerDesconto,
  linhaDoDesconto,
  notasComDesconto,
  type TipoDesconto,
} from "@/lib/desconto-locacao";

type Locacao = {
  id: string;
  equipment_id: string;
  event_date: string;
  event_date_end: string | null;
  shots: number;
  calculated_value: number;
  payment_method: string;
  status: string;
  notes: string | null;
};

export default function DarDescontoLocacao({ rentalId, saldo }: { rentalId: string; saldo: number }) {
  const router = useRouter();
  const somenteLeitura = useSomenteLeitura();
  const [aberto, setAberto] = useState(false);
  const [carregando, setCarregando] = useState(false);
  const [loc, setLoc] = useState<Locacao | null>(null);
  const [recebido, setRecebido] = useState(0);
  const [tipo, setTipo] = useState<TipoDesconto>("reais");
  const [texto, setTexto] = useState("");
  const [motivo, setMotivo] = useState("");
  const [salvando, setSalvando] = useState(false);

  if (somenteLeitura || saldo <= 0.009) return null;

  async function abrir() {
    setAberto(true);
    setCarregando(true);
    setTexto("");
    setMotivo("");
    const supabase = createClient();
    const [r, p, t] = await Promise.all([
      supabase
        .from("rentals")
        .select("id, equipment_id, event_date, event_date_end, shots, calculated_value, payment_method, status, notes")
        .eq("id", rentalId)
        .maybeSingle(),
      supabase.from("rental_payments").select("valor").eq("rental_id", rentalId),
      supabase.from("calendar_events").select("taxa_valor").eq("rental_id", rentalId).eq("taxa_status", "paga"),
    ]);
    setCarregando(false);
    if (r.error || p.error || t.error || !r.data) {
      setAberto(false);
      return avisar("Não foi possível abrir a locação. Confira a internet e tente de novo.", "erro");
    }
    setLoc(r.data as Locacao);
    const soma =
      (p.data ?? []).reduce((s, x) => s + Number((x as { valor: number }).valor || 0), 0) +
      (t.data ?? []).reduce((s, x) => s + Number((x as { taxa_valor: number | null }).taxa_valor || 0), 0);
    setRecebido(soma);
  }

  const valor = Number(loc?.calculated_value ?? 0);
  const maximo = loc ? descontoMaximo(valor, recebido, saldo) : 0;
  const desconto = loc ? lerDesconto(texto, tipo, valor) : null;
  const passou = desconto != null && desconto > maximo + 0.005;

  async function salvar() {
    if (!loc) return;
    if (desconto == null) return avisar("Digite o desconto.", "erro");
    if (passou) return avisar(`O desconto pode ser no máximo ${formatCurrency(maximo)}.`, "erro");
    const novoValor = Math.round((valor - desconto) * 100) / 100;
    const pct = tipo === "porcento" ? Number(texto.replace(",", ".")) : null;
    const linha = linhaDoDesconto(desconto, valor, formatDate(hojeLocal()), motivo, pct);
    setSalvando(true);
    const { error } = await createClient().rpc("update_rental", {
      p_rental_id: loc.id,
      p_equipment_id: loc.equipment_id,
      p_event_date: loc.event_date,
      p_shots: loc.shots,
      p_calculated_value: novoValor,
      p_payment_method: loc.payment_method,
      p_status: loc.status,
      p_notes: notasComDesconto(loc.notes, linha),
      p_event_date_end: loc.event_date_end,
    });
    setSalvando(false);
    if (error) return avisar(error.message, "erro");
    setAberto(false);
    window.dispatchEvent(new Event(EVENTO_PENDENCIAS));
    avisar(`Desconto de ${formatCurrency(desconto)} dado. ${saldo - desconto > 0.009 ? `Falta ${formatCurrency(saldo - desconto)}.` : "Locação quitada."}`);
    router.refresh();
  }

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          abrir();
        }}
        className="mt-1.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-neutral-300 py-1.5 text-xs font-medium text-neutral-700"
      >
        <BadgePercent size={14} /> Dar desconto no que falta
      </button>
      {aberto &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setAberto(false)}>
            <div className="w-full max-w-md rounded-t-2xl bg-white p-5 shadow-2xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-base font-semibold text-neutral-900">
                  <BadgePercent size={18} className="text-brand-teal-dark" /> Dar desconto
                </h2>
                <button type="button" onClick={() => setAberto(false)} aria-label="Fechar" className="text-neutral-400">
                  <X size={18} />
                </button>
              </div>
              {carregando || !loc ? (
                <p className="mt-4 text-sm text-neutral-500">Carregando...</p>
              ) : (
                <div className="mt-3 space-y-3">
                  <div className="rounded-xl bg-neutral-50 px-3 py-2 text-xs text-neutral-600">
                    <p>Locação de {formatDate(loc.event_date)}: {formatCurrency(valor)}</p>
                    {recebido > 0 && <p>Já recebido: {formatCurrency(recebido)}</p>}
                    <p className="font-semibold text-amber-700">Falta: {formatCurrency(saldo)}</p>
                  </div>
                  {maximo <= 0 ? (
                    <p className="text-sm text-rose-600">
                      O que falta é só o deslocamento cobrado à parte; não dá para descontar do valor da locação.
                    </p>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        {(["reais", "porcento"] as const).map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => setTipo(t)}
                            className={`rounded-lg border py-2 text-xs font-semibold ${tipo === t ? "border-brand-teal bg-brand-teal/10 text-brand-teal-dark" : "border-neutral-300 text-neutral-600"}`}
                          >
                            {t === "reais" ? "Em R$" : "Em % do valor"}
                          </button>
                        ))}
                      </div>
                      <input
                        inputMode="decimal"
                        autoFocus
                        value={texto}
                        onChange={(e) => setTexto(e.target.value)}
                        placeholder={tipo === "reais" ? "Desconto em R$ (ex.: 200)" : "Desconto em % (ex.: 10)"}
                        className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-base"
                      />
                      <button type="button" onClick={() => { setTipo("reais"); setTexto(String(maximo).replace(".", ",")); }} className="text-xs text-brand-teal underline underline-offset-2">
                        Perdoar tudo que falta ({formatCurrency(maximo)})
                      </button>
                      <input
                        value={motivo}
                        onChange={(e) => setMotivo(e.target.value)}
                        maxLength={200}
                        placeholder="Motivo (opcional)"
                        className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-base"
                      />
                      {desconto != null && (
                        <p className={`text-sm ${passou ? "text-rose-600" : "text-neutral-700"}`}>
                          {passou
                            ? `Passa do máximo (${formatCurrency(maximo)}).`
                            : `Desconto de ${formatCurrency(desconto)}: a locação fica ${formatCurrency(valor - desconto)} e falta ${formatCurrency(Math.max(0, saldo - desconto))}.`}
                        </p>
                      )}
                      <button
                        type="button"
                        disabled={salvando || desconto == null || passou}
                        onClick={salvar}
                        className="w-full rounded-xl bg-neutral-900 py-2.5 text-sm font-semibold text-white disabled:opacity-40"
                      >
                        {salvando ? "Salvando..." : "Dar desconto"}
                      </button>
                      <p className="text-[11px] text-neutral-400">Fica escrito nas observações da locação e no histórico.</p>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
