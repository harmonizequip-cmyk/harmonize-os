"use client";

// Outros endereços onde a cliente atende (clients.enderecos_extras, até 3).
// Usado no formulário de cadastro e no Editar cliente. Linha sem cidade é ignorada ao gravar.

import { Plus, X } from "lucide-react";
import { MAX_ENDERECOS_EXTRAS } from "@/lib/enderecos-cliente";

export interface EnderecoEditavel {
  endereco: string;
  cidade: string;
  uf: string;
}

export default function OutrosEnderecos({
  valor,
  onChange,
  compacto = false,
}: {
  valor: EnderecoEditavel[];
  onChange: (v: EnderecoEditavel[]) => void;
  compacto?: boolean;
}) {
  const campo = compacto
    ? "w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
    : "w-full rounded-lg border border-neutral-300 px-3 py-2.5 text-base text-neutral-900";
  const mudar = (i: number, k: keyof EnderecoEditavel, v: string) => onChange(valor.map((e, j) => (j === i ? { ...e, [k]: v } : e)));

  return (
    <div className="space-y-2">
      {valor.map((e, i) => (
        <div key={i} className="relative space-y-2 rounded-xl border border-neutral-200 bg-neutral-50 p-3">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-neutral-600">Outro endereço {valor.length > 1 ? i + 1 : ""}</p>
            <button
              type="button"
              onClick={() => onChange(valor.filter((_, j) => j !== i))}
              aria-label="Tirar este endereço"
              className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-neutral-500 ring-1 ring-neutral-200"
            >
              <X size={14} />
            </button>
          </div>
          <input value={e.endereco} onChange={(ev) => mudar(i, "endereco", ev.target.value)} placeholder="Endereço (rua, número, bairro)" className={campo} />
          <div className="grid grid-cols-[1fr_72px] gap-2">
            <input value={e.cidade} onChange={(ev) => mudar(i, "cidade", ev.target.value)} placeholder="Cidade *" className={campo} />
            <input value={e.uf} onChange={(ev) => mudar(i, "uf", ev.target.value)} placeholder="UF" maxLength={2} className={campo} />
          </div>
        </div>
      ))}
      {valor.length < MAX_ENDERECOS_EXTRAS && (
        <button
          type="button"
          onClick={() => onChange([...valor, { endereco: "", cidade: "", uf: "" }])}
          className={`flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-neutral-300 font-medium text-neutral-700 ${compacto ? "py-2 text-sm" : "min-h-11 text-sm"}`}
        >
          <Plus size={15} /> {valor.length ? "Adicionar mais um endereço" : "Atendo em outro endereço também"}
        </button>
      )}
    </div>
  );
}

/** Para gravar: só as linhas com cidade. */
export function enderecosParaGravar(v: EnderecoEditavel[]) {
  return v
    .map((e) => ({ endereco: e.endereco.trim() || null, cidade: e.cidade.trim(), uf: e.uf.trim().toUpperCase() || null }))
    .filter((e) => e.cidade);
}

/** Da lista do banco para os campos da tela. */
export function enderecosParaEditar(bruto: unknown): EnderecoEditavel[] {
  if (!Array.isArray(bruto)) return [];
  return bruto
    .filter((e) => e && typeof e === "object")
    .map((e: any) => ({ endereco: String(e.endereco ?? ""), cidade: String(e.cidade ?? ""), uf: String(e.uf ?? "") }));
}
