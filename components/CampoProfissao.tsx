"use client";

// Profissão em botões de toque, mais a especialidade (todas; lib/profissao.ts).
// Usado no formulário de cadastro (/cadastro/<token>) e no portal ("Complete seu cadastro").

import { ESPECIALIDADE_MAX, PROFISSOES, perguntaEspecialidade } from "@/lib/profissao";

export default function CampoProfissao({
  profissao,
  especialidade,
  onChange,
  obrigatorio = true,
}: {
  profissao: string;
  especialidade: string;
  onChange: (v: { profissao: string; especialidade: string }) => void;
  obrigatorio?: boolean;
}) {
  const pergunta = perguntaEspecialidade(profissao);
  return (
    <div className="space-y-2">
      <p className="block text-sm font-medium text-neutral-700">Sua profissão{obrigatorio ? " *" : ""}</p>
      <div className="grid grid-cols-2 gap-2">
        {PROFISSOES.map((p) => {
          const marcada = profissao === p.id;
          return (
            <button
              key={p.id}
              type="button"
              aria-pressed={marcada}
              onClick={() => onChange({ profissao: p.id, especialidade: p.id === profissao || (p.id !== "outra" && profissao !== "outra") ? especialidade : "" })}
              className={`min-h-11 rounded-lg border px-3 py-2 text-sm font-medium ${marcada ? "border-brand-teal bg-brand-teal/10 text-neutral-900 ring-1 ring-brand-teal" : "border-neutral-300 bg-white text-neutral-700"}`}
            >
              {p.rotulo}
            </button>
          );
        })}
      </div>
      {pergunta && (
        <label className="block text-sm font-medium text-neutral-700">
          {pergunta.rotulo}
          {profissao === "outra" ? " *" : " (opcional)"}
          <input
            value={especialidade}
            onChange={(e) => onChange({ profissao, especialidade: e.target.value })}
            maxLength={ESPECIALIDADE_MAX}
            placeholder={pergunta.exemplo}
            autoComplete="off"
            className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2.5 text-base text-neutral-900"
          />
        </label>
      )}
    </div>
  );
}

/** Erro para mostrar antes de enviar (null = ok). */
export function problemaProfissao(profissao: string, especialidade: string): string | null {
  if (!profissao) return "Escolha a sua profissão.";
  if (profissao === "outra" && !especialidade.trim()) return "Escreva qual é a sua profissão.";
  return null;
}
