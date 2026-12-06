"use client";

import { useMemo, useState } from "react";
import { ReceiptText } from "lucide-react";
import CalculoImagemBotao from "@/components/CalculoImagemBotao";
import { montarDadosExtrato, periodoExtrato, type LocacaoExtrato } from "@/lib/extrato-locacoes";
import { DEFAULT_PRICING, type PricingConfig } from "@/lib/rental-pricing";
import type { FormaCobranca } from "@/lib/forma-cobranca";
import { formatCurrency } from "@/lib/format";
import { hojeLocal } from "@/lib/period";

/**
 * Conta em aberto na ficha da cliente (pedido do dono, 28/11/2026): marca as
 * locações que ainda têm saldo e gera UMA imagem com a conta de cada uma e a
 * soma, para mandar à cliente conferir. Não grava nada.
 */
export default function ContaEmAbertoCard({
  cliente,
  whatsapp,
  locacoes,
  pricing,
  tabelaAntiga,
  forma,
}: {
  cliente: string | null;
  whatsapp?: string | null;
  locacoes: LocacaoExtrato[];
  pricing?: PricingConfig;
  tabelaAntiga?: boolean;
  forma?: FormaCobranca | null;
}) {
  const ordenadas = useMemo(() => [...locacoes].sort((a, b) => a.data.localeCompare(b.data)), [locacoes]);
  const [marcadas, setMarcadas] = useState<Set<string>>(() => new Set(locacoes.map((l) => l.id)));
  const escolhidas = ordenadas.filter((l) => marcadas.has(l.id));
  const total = escolhidas.reduce((s, l) => s + l.saldo, 0);
  const dados = useMemo(
    () =>
      escolhidas.length
        ? montarDadosExtrato({ cliente, locacoes: escolhidas, pricing: pricing ?? DEFAULT_PRICING, tabelaAntiga, forma, hoje: hojeLocal() })
        : null,
    [cliente, escolhidas, pricing, tabelaAntiga, forma]
  );

  if (ordenadas.length === 0) return null;

  function alternar(id: string) {
    setMarcadas((m) => {
      const n = new Set(m);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  return (
    <div className="cartao mb-3 p-4">
      <div className="flex items-center gap-2">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
          <ReceiptText size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-neutral-900">Conta em aberto</p>
          <p className="text-xs text-neutral-500">Marque as locações e gere a imagem com a soma para ela conferir.</p>
        </div>
      </div>
      <ul className="mt-3 space-y-1.5">
        {ordenadas.map((l) => (
          <li key={l.id}>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-neutral-200 px-3 py-2">
              <input type="checkbox" checked={marcadas.has(l.id)} onChange={() => alternar(l.id)} className="h-5 w-5 accent-brand-teal" />
              <span className="min-w-0 flex-1 text-sm text-neutral-800">
                {periodoExtrato(l)}
                {l.equipamento ? ` · ${l.equipamento}` : ""}
              </span>
              <span className="text-sm font-semibold text-amber-700">{formatCurrency(l.saldo)}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-center justify-between text-sm">
        <span className="text-neutral-600">
          {escolhidas.length === 1 ? "1 locação marcada" : `${escolhidas.length} locações marcadas`}
        </span>
        <span className="text-base font-extrabold text-neutral-900">{formatCurrency(total)}</span>
      </div>
      <div className="mt-3">
        {dados ? (
          <CalculoImagemBotao dados={dados} whatsapp={whatsapp} rotulo="Gerar imagem com a soma" />
        ) : (
          <p className="text-center text-xs text-neutral-500">Marque pelo menos uma locação.</p>
        )}
      </div>
    </div>
  );
}
