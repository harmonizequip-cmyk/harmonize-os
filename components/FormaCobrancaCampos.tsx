"use client";

// Forma de cobrança combinada com a cliente (pedido do dono, 06/12/2026), no
// Editar cliente: tabela, desconto fixo nos disparos, aluguel da tabela antiga e
// adicionais fixos. A calculadora já abre com isso. Regras em lib/forma-cobranca.ts.

import { Plus, X } from "lucide-react";
import { TABELA_ANTIGA, TABELA_HORA } from "@/lib/rental-pricing";
import { MAX_ADICIONAIS, ROTULO_ALUGUEL, ROTULO_TABELA, type AluguelCobranca, type RascunhoCobranca, type TabelaCobranca } from "@/lib/forma-cobranca";

const TABELAS: TabelaCobranca[] = ["normal", "antiga", "hora", "negociado"];
const DICA: Record<TabelaCobranca, string> = {
  normal: "Faixas de Configurações > Preços.",
  antiga: `Aluguel R$ ${TABELA_ANTIGA.aluguel},00 + R$ 0,12 até 40.000, R$ 0,10 até 80.000 e R$ 0,08 acima; mínimo de 15.000 disparos.`,
  hora: "Pacote de 4, 6 ou 10 horas, hora excedente e membrana.",
  negociado: "Um valor fixo por disparo, combinado com ela.",
};

function botao(ativo: boolean) {
  return `rounded-lg border px-2 py-2 text-xs font-semibold ${ativo ? "border-brand-teal bg-brand-teal/10 text-brand-teal-dark" : "border-neutral-300 text-neutral-600"}`;
}

export default function FormaCobrancaCampos({ valor, onChange }: { valor: RascunhoCobranca; onChange: (r: RascunhoCobranca) => void }) {
  const set = (p: Partial<RascunhoCobranca>) => onChange({ ...valor, ...p });
  return (
    <div className="space-y-3 rounded-lg border border-neutral-300 p-3">
      <div>
        <p className="text-sm font-medium text-neutral-800">Forma de cobrança combinada</p>
        <p className="text-xs text-neutral-600">A calculadora já abre assim para esta cliente; dá para mudar só naquela locação.</p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {TABELAS.map((t) => (
          <button key={t} type="button" onClick={() => set({ tabela: t })} className={botao(valor.tabela === t)}>
            {ROTULO_TABELA[t]}
          </button>
        ))}
      </div>
      <p className="text-xs text-neutral-500">{DICA[valor.tabela]}</p>

      {valor.tabela === "negociado" && (
        <label className="block text-xs font-medium text-neutral-600">
          Custo por disparo (R$)
          <input
            value={valor.custo}
            onChange={(e) => set({ custo: e.target.value.replace(/[^\d,.]/g, "") })}
            inputMode="decimal"
            placeholder="Ex.: 0,065"
            className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-base"
          />
        </label>
      )}

      {valor.tabela === "hora" && (
        <div>
          <p className="mb-1 text-xs font-medium text-neutral-600">Pacote que ela costuma usar (opcional)</p>
          <div className="grid grid-cols-3 gap-2">
            {TABELA_HORA.pacotes.map((p) => (
              <button key={p.horas} type="button" onClick={() => set({ pacoteHoras: valor.pacoteHoras === p.horas ? null : p.horas })} className={botao(valor.pacoteHoras === p.horas)}>
                {p.horas} h
              </button>
            ))}
          </div>
        </div>
      )}

      {valor.tabela === "antiga" && (
        <div>
          <p className="mb-1 text-xs font-medium text-neutral-600">Aluguel de R$ {TABELA_ANTIGA.aluguel},00</p>
          <div className="space-y-1.5">
            {(["tabela", "sempre", "nenhum"] as AluguelCobranca[]).map((a) => (
              <label key={a} className="flex items-center gap-2 text-sm text-neutral-700">
                <input type="radio" name="aluguel-combinado" checked={valor.aluguel === a} onChange={() => set({ aluguel: a })} className="h-4 w-4 accent-brand-teal" />
                {a === "sempre" ? "Sempre 1 aluguel (mesmo acima de 80.000)" : ROTULO_ALUGUEL[a]}
              </label>
            ))}
          </div>
        </div>
      )}

      <label className="block text-xs font-medium text-neutral-600">
        Desconto combinado nos disparos (opcional)
        <div className="mt-1 flex w-32 items-center rounded-lg border border-neutral-300 px-2">
          <input
            value={valor.desconto}
            onChange={(e) => set({ desconto: e.target.value.replace(/[^\d,.]/g, "") })}
            inputMode="decimal"
            placeholder="Ex.: 15"
            className="w-full py-2 text-right text-base outline-none"
          />
          <span className="pl-1 text-sm text-neutral-500">%</span>
        </div>
        <span className="mt-1 block font-normal text-neutral-500">Só sobre o valor dos disparos; aluguel e adicionais ficam cheios.</span>
      </label>

      <div>
        <p className="mb-1 text-xs font-medium text-neutral-600">Adicionais fixos em toda locação (opcional)</p>
        <div className="space-y-2">
          {valor.adicionais.map((a, i) => (
            <div key={i} className="flex gap-2">
              <input
                value={a.nome}
                onChange={(e) => set({ adicionais: valor.adicionais.map((x, j) => (j === i ? { ...x, nome: e.target.value } : x)) })}
                placeholder="Nome (ex.: Aluguel)"
                maxLength={60}
                className="min-w-0 flex-1 rounded-lg border border-neutral-300 px-3 py-2 text-base"
              />
              <input
                value={a.valor}
                onChange={(e) => set({ adicionais: valor.adicionais.map((x, j) => (j === i ? { ...x, valor: e.target.value.replace(/[^\d,.]/g, "") } : x)) })}
                inputMode="decimal"
                placeholder="R$"
                className="w-24 rounded-lg border border-neutral-300 px-3 py-2 text-right text-base"
              />
              <button type="button" aria-label="Tirar adicional" onClick={() => set({ adicionais: valor.adicionais.filter((_, j) => j !== i) })} className="px-1 text-neutral-400">
                <X size={16} />
              </button>
            </div>
          ))}
          {valor.adicionais.length < MAX_ADICIONAIS && (
            <button
              type="button"
              onClick={() => set({ adicionais: [...valor.adicionais, { nome: "", valor: "" }] })}
              className="inline-flex items-center gap-1 text-xs font-semibold text-brand-teal"
            >
              <Plus size={14} /> Adicionar adicional fixo
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
