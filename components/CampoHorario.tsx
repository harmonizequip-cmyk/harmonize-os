"use client";

// Horário do atendimento (opcional): início e, se quiser, fim. Regras em lib/horario.ts.

import { Clock } from "lucide-react";
import { problemaHorario } from "@/lib/horario";

export default function CampoHorario({
  inicio,
  fim,
  onChange,
  rotulo = "Horário (opcional, se já combinado)",
}: {
  inicio: string;
  fim: string;
  onChange: (inicio: string, fim: string) => void;
  rotulo?: string;
}) {
  const erro = problemaHorario(inicio, fim);
  return (
    <div>
      <p className="mb-1 flex items-center gap-1 text-xs font-medium text-neutral-600">
        <Clock size={13} /> {rotulo}
      </p>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-[11px] text-neutral-500">
          Começa às
          <input
            type="time"
            value={inicio}
            onChange={(e) => onChange(e.target.value, fim)}
            className="mt-0.5 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm text-neutral-900"
          />
        </label>
        <label className="text-[11px] text-neutral-500">
          Termina às (opcional)
          <input
            type="time"
            value={fim}
            disabled={!inicio}
            onChange={(e) => onChange(inicio, e.target.value)}
            className="mt-0.5 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm text-neutral-900 disabled:bg-neutral-50"
          />
        </label>
      </div>
      {(inicio || fim) && (
        <button type="button" onClick={() => onChange("", "")} className="mt-1 text-xs font-medium text-neutral-500 underline">
          Tirar horário
        </button>
      )}
      {erro && <p className="mt-1 text-xs text-rose-600">{erro}</p>}
    </div>
  );
}
