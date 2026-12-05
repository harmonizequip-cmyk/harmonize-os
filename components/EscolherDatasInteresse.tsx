"use client";

// Calendário do formulário de cadastro para a cliente marcar as datas em que
// gostaria de alugar (regras em lib/datas-interesse.ts). Não mostra se a data
// está livre: a agenda não é pública. Ocupada, ela fica na espera.

import { useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { DATAS_INTERESSE_MAX, MESES_A_FRENTE, gradeDoMes, rotuloDataCurta } from "@/lib/datas-interesse";

const SEMANA = ["D", "S", "T", "Q", "Q", "S", "S"];

export default function EscolherDatasInteresse({
  hoje,
  valor,
  onChange,
  mesesAFrente = MESES_A_FRENTE,
}: {
  hoje: string;
  valor: string[];
  onChange: (v: string[]) => void;
  /** Até quantos meses à frente (padrão 3, o do formulário; o portal usa 6). */
  mesesAFrente?: number;
}) {
  const anoHoje = Number(hoje.slice(0, 4));
  const mesHoje = Number(hoje.slice(5, 7));
  const [desloc, setDesloc] = useState(0);
  const ano = anoHoje + Math.floor((mesHoje - 1 + desloc) / 12);
  const mes = ((mesHoje - 1 + desloc) % 12) + 1;
  const nomeMes = new Date(Date.UTC(ano, mes - 1, 15)).toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
  const cheio = valor.length >= DATAS_INTERESSE_MAX;

  function alternar(iso: string) {
    if (valor.includes(iso)) onChange(valor.filter((d) => d !== iso));
    else if (!cheio) onChange([...valor, iso].sort());
  }

  return (
    <div className="rounded-xl border border-neutral-200 bg-white p-3">
      <div className="mb-2 flex items-center justify-between">
        <button
          type="button"
          aria-label="Mês anterior"
          disabled={desloc === 0}
          onClick={() => setDesloc((x) => x - 1)}
          className="flex h-10 w-10 items-center justify-center rounded-lg text-neutral-600 disabled:opacity-30"
        >
          <ChevronLeft size={18} />
        </button>
        <p className="text-sm font-semibold capitalize text-neutral-900">{nomeMes}</p>
        <button
          type="button"
          aria-label="Próximo mês"
          disabled={desloc >= mesesAFrente}
          onClick={() => setDesloc((x) => x + 1)}
          className="flex h-10 w-10 items-center justify-center rounded-lg text-neutral-600 disabled:opacity-30"
        >
          <ChevronRight size={18} />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center">
        {SEMANA.map((s, i) => (
          <span key={i} className="text-[11px] font-semibold text-neutral-400">
            {s}
          </span>
        ))}
        {gradeDoMes(ano, mes, hoje).map((g, i) => {
          if (!g.iso) return <span key={i} />;
          const marcada = valor.includes(g.iso);
          const travada = g.bloqueado || (cheio && !marcada);
          return (
            <button
              key={g.iso}
              type="button"
              disabled={travada}
              aria-pressed={marcada}
              aria-label={rotuloDataCurta(g.iso)}
              onClick={() => alternar(g.iso!)}
              className={`h-10 rounded-full text-sm ${
                marcada
                  ? "bg-brand-teal font-bold text-white"
                  : g.bloqueado
                    ? "text-neutral-300"
                    : "text-neutral-800 hover:bg-brand-teal/10 disabled:text-neutral-300"
              }`}
            >
              {g.dia}
            </button>
          );
        })}
      </div>
      {valor.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {valor.map((iso) => (
            <button
              key={iso}
              type="button"
              onClick={() => alternar(iso)}
              className="inline-flex min-h-9 items-center gap-1 rounded-full bg-brand-teal/10 px-2.5 text-xs font-semibold capitalize text-neutral-800"
            >
              {rotuloDataCurta(iso)} <X size={13} aria-label="tirar" />
            </button>
          ))}
        </div>
      )}
      <p className="mt-2 text-xs text-neutral-500">
        {cheio ? `Você marcou ${DATAS_INTERESSE_MAX} datas, o máximo.` : `Até ${DATAS_INTERESSE_MAX} datas. Domingo não tem atendimento.`}
      </p>
    </div>
  );
}
