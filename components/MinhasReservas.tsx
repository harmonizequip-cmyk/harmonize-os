// "Minhas reservas" no portal (05/12/2026, pedido do dono): a cliente vê os
// atendimentos de HIPRO dela de hoje em diante. Pré-reserva (taxa pendente) e
// Reservado (taxa paga ou isenta, reserva confirmada ou locação criada).
// Dados por minhas_reservas(); regras em lib/pedidos-data.ts.

import Link from "next/link";
import { CalendarCheck2, Clock3, Hourglass, MapPin } from "lucide-react";
import { rotuloDataCurta } from "@/lib/datas-interesse";
import { rotuloReserva, type MinhaReserva } from "@/lib/pedidos-data";
import PagarTaxaReserva from "@/components/PagarTaxaReserva";

function horario(r: MinhaReserva) {
  if (!r.hora_inicio) return null;
  return r.hora_fim ? `das ${r.hora_inicio} às ${r.hora_fim}` : `às ${r.hora_inicio}`;
}

export function CartaoReserva({ r, whatsappHarmonize = null, demo = false }: { r: MinhaReserva; whatsappHarmonize?: string | null; demo?: boolean }) {
  const s = rotuloReserva(r);
  const ok = r.situacao === "reservado";
  const hora = horario(r);
  return (
    <div className={`rounded-xl border p-3 ${ok ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-bold capitalize text-neutral-900">
          {rotuloDataCurta(r.data)}
          {r.ate && r.ate > r.data ? ` a ${rotuloDataCurta(r.ate)}` : ""}
          <span className="ml-1.5 text-xs font-semibold normal-case text-neutral-500">{r.hipro}</span>
        </p>
        <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold ${ok ? "bg-emerald-600 text-white" : "bg-amber-500 text-white"}`}>
          {ok ? <CalendarCheck2 size={13} /> : <Hourglass size={13} />} {s.titulo}
        </span>
      </div>
      {(hora || r.cidade) && (
        <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-neutral-600">
          {hora && (
            <span className="inline-flex items-center gap-1">
              <Clock3 size={12} /> {hora}
            </span>
          )}
          {r.cidade && (
            <span className="inline-flex items-center gap-1 capitalize">
              <MapPin size={12} /> {r.cidade.toLowerCase()}
            </span>
          )}
        </p>
      )}
      <p className={`mt-1 text-xs ${ok ? "text-emerald-900" : "text-amber-900"}`}>{s.detalhe}</p>
      {!ok && <PagarTaxaReserva r={r} whatsappHarmonize={whatsappHarmonize} demo={demo} />}
    </div>
  );
}

export default function MinhasReservas({
  reservas,
  erro,
  whatsappHarmonize = null,
  demo = false,
}: {
  reservas: MinhaReserva[];
  erro?: string | null;
  whatsappHarmonize?: string | null;
  demo?: boolean;
}) {
  return (
    <section className="cartao space-y-2 p-4">
      <h2 className="text-sm font-bold text-neutral-900">Minhas reservas</h2>
      {erro && <p className="text-sm text-rose-700">{erro}</p>}
      {!erro && reservas.length === 0 && <p className="text-sm text-neutral-500">Nenhuma reserva marcada daqui para a frente.</p>}
      {reservas.map((r) => (
        <CartaoReserva key={r.id} r={r} whatsappHarmonize={whatsappHarmonize} demo={demo} />
      ))}
    </section>
  );
}

/** Destaque da próxima reserva na página inicial do portal. */
export function ProximaReserva({ reservas, whatsappHarmonize = null }: { reservas: MinhaReserva[]; whatsappHarmonize?: string | null }) {
  const r = reservas[0];
  if (!r) return null;
  return (
    <div className="mb-4">
      <p className="mb-1 text-xs font-semibold text-neutral-500">Sua próxima reserva</p>
      <CartaoReserva r={r} whatsappHarmonize={whatsappHarmonize} />
      <Link href="/portal/datas" className="mt-1 block text-right text-xs font-semibold text-brand-teal-dark">
        {reservas.length > 1 ? `Ver as ${reservas.length} reservas` : "Minhas reservas e pedidos de data"}
      </Link>
    </div>
  );
}
