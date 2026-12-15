"use client";

// Janela "Isto ainda NÃO é reserva" do portal (15/12/2026, pedido do dono: a
// cliente marcava a data e achava que já tinha reservado). Abre antes de enviar
// o pedido de interesse (ela precisa marcar "Entendi") e depois de enviar
// (repete os passos para confirmar de verdade). Abre por portal no <body>.

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CalendarCheck2, CheckCircle2, CreditCard, Loader2, MessageCircle, Send } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { rotuloDataCurta } from "@/lib/datas-interesse";
import { PRAZO_HORAS } from "@/lib/fila-datas";
import { formatCurrency } from "@/lib/format";

export const PASSOS_CONFIRMAR = (taxa: number | null) => [
  { icone: MessageCircle, titulo: "A Harmonize confere a agenda", texto: "Você recebe a resposta no seu WhatsApp: se a data está livre ou se há outras opções." },
  {
    icone: CreditCard,
    titulo: "Data livre: pague a taxa de reserva",
    texto: `Você tem ${PRAZO_HORAS} horas para pagar a taxa de reserva${taxa ? ` (${formatCurrency(taxa)})` : ""}. Sem o pagamento nesse prazo, a data passa para a próxima pessoa da fila.`,
  },
  { icone: CalendarCheck2, titulo: "Pronto: reserva confirmada", texto: "A data só está garantida quando aparecer em “Minhas reservas” como Reservado." },
];

export default function AvisoNaoReserva({
  modo,
  datas,
  enviando = false,
  onConfirmar,
  onFechar,
}: {
  modo: "antes" | "depois";
  datas: string[];
  enviando?: boolean;
  onConfirmar?: () => void;
  onFechar: () => void;
}) {
  const [entendi, setEntendi] = useState(false);
  const [taxa, setTaxa] = useState<number | null>(null);
  const [montado, setMontado] = useState(false);

  useEffect(() => {
    setMontado(true);
    createClient()
      .rpc("valor_taxa_atual")
      .then(({ data, error }) => {
        if (!error && Number(data) > 0) setTaxa(Number(data));
      });
  }, []);

  if (!montado) return null;
  const passos = PASSOS_CONFIRMAR(taxa);

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/50 p-3 sm:items-center" onClick={() => !enviando && onFechar()}>
      <div
        role="dialog"
        aria-modal="true"
        className="max-h-[calc(100dvh-1.5rem)] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {modo === "depois" ? (
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
              <CheckCircle2 size={24} />
            </span>
            <div>
              <h2 className="text-lg font-bold text-neutral-900">Pedido de interesse enviado</h2>
              <p className="text-sm font-semibold text-rose-700">Ainda NÃO é uma reserva.</p>
            </div>
          </div>
        ) : (
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
              <AlertTriangle size={24} />
            </span>
            <div>
              <h2 className="text-lg font-bold text-neutral-900">Atenção: isto NÃO é uma reserva</h2>
              <p className="text-sm text-neutral-600">Você está mostrando interesse nestas datas. Elas ainda não são suas.</p>
            </div>
          </div>
        )}

        {datas.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {datas.map((d) => (
              <span key={d} className="rounded-full bg-neutral-100 px-2.5 py-1 text-xs font-semibold capitalize text-neutral-800">
                {rotuloDataCurta(d)}
              </span>
            ))}
          </div>
        )}

        <div className="space-y-2">
          <p className="text-sm font-bold text-neutral-900">Como a reserva é confirmada:</p>
          <ol className="space-y-2">
            {passos.map((p, i) => (
              <li key={p.titulo} className="flex items-start gap-3 rounded-xl bg-neutral-50 p-3">
                <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-brand-teal text-sm font-bold text-white">{i + 1}</span>
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-sm font-semibold text-neutral-900">
                    <p.icone size={15} className="text-brand-teal-dark" /> {p.titulo}
                  </p>
                  <p className="text-xs text-neutral-600">{p.texto}</p>
                </div>
              </li>
            ))}
          </ol>
          <p className="text-xs text-neutral-500">Se mais de uma pessoa pedir a mesma data, a preferência é de quem pediu primeiro.</p>
        </div>

        {modo === "antes" ? (
          <>
            <label className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3">
              <input type="checkbox" checked={entendi} onChange={(e) => setEntendi(e.target.checked)} className="mt-0.5 h-5 w-5 flex-shrink-0 accent-[#1F9E97]" />
              <span className="text-sm font-semibold text-amber-900">Entendi que é só um pedido de interesse e que a data só fica minha depois de pagar a taxa de reserva.</span>
            </label>
            <div className="flex gap-2">
              <button onClick={onFechar} disabled={enviando} className="min-h-12 flex-1 rounded-xl border border-neutral-300 text-sm font-semibold text-neutral-700 disabled:opacity-50">
                Voltar
              </button>
              <button
                onClick={onConfirmar}
                disabled={!entendi || enviando}
                className="flex min-h-12 flex-[2] items-center justify-center gap-2 rounded-xl bg-brand-gradient px-3 text-sm font-bold text-white disabled:opacity-40"
              >
                {enviando ? <Loader2 size={17} className="animate-spin" /> : <Send size={17} />} Enviar pedido de interesse
              </button>
            </div>
          </>
        ) : (
          <button onClick={onFechar} className="min-h-12 w-full rounded-xl bg-neutral-900 text-sm font-bold text-white">
            Entendi
          </button>
        )}
      </div>
    </div>,
    document.body
  );
}
