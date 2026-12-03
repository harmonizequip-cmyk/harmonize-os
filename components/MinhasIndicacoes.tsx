"use client";

// "Minhas indicações" (03/12/2026, pedido do dono): a cliente acompanha quem
// indicou, se já alugou (só conta quem alugou), os vouchers disponíveis, os já
// usados e quanto falta para cada indicação passar a valer 15%. No portal só com
// o recurso "indicacoes-portal" liberado; o dono vê a prévia de qualquer cliente.
// Dados de minhas_indicacoes() / indicacoes_da_cliente(); regras em lib/indicacao.ts.

import { useState } from "react";
import { Check, Clock, Copy, Gift, Send, Ticket, TrendingUp, UserRound } from "lucide-react";
import {
  INDICACOES_PARA_SUBIR,
  PERCENTUAL_INDICACAO,
  PERCENTUAL_INDICACAO_NIVEL,
  mensagemConviteColega,
  nivelIndicacoes,
  situacaoDesconto,
  textoVencimento,
  diasParaVencer,
  type ResumoIndicacoes,
} from "@/lib/indicacao";

const br = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");
const pct = (n: number) => `${String(Number(n)).replace(".", ",")}%`;

export default function MinhasIndicacoes({ dados, erro, hoje }: { dados: ResumoIndicacoes | null; erro?: string | null; hoje: string }) {
  const [copiado, setCopiado] = useState(false);
  if (erro || !dados) {
    return <p className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{erro ?? "Não consegui carregar suas indicações."}</p>;
  }
  const nivel = nivelIndicacoes(dados.alugaram);
  const disponiveis = dados.descontos.filter((d) => situacaoDesconto(d, hoje) === "disponivel").sort((a, b) => a.valido_ate.localeCompare(b.valido_ate));
  const usados = dados.descontos.filter((d) => d.usado_em);
  const vencidos = dados.descontos.filter((d) => situacaoDesconto(d, hoje) === "vencido");
  const link = typeof window !== "undefined" ? `${window.location.origin}/indicacao/${dados.codigo}` : `/indicacao/${dados.codigo}`;
  const texto = mensagemConviteColega(link);
  const progresso = Math.min(dados.alugaram, INDICACOES_PARA_SUBIR - 1);

  async function compartilhar() {
    try {
      if (navigator.share) {
        await navigator.share({ text: texto });
        return;
      }
    } catch {
      return; // cancelou
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, "_blank");
  }

  async function copiar() {
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2500);
    } catch {
      // sem área de transferência
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className="cartao relative overflow-hidden p-5">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-teal/10 text-brand-teal-dark">
            <Gift size={22} />
          </span>
          <div>
            <p className="text-lg font-bold text-neutral-900">Minhas indicações</p>
            <p className="text-xs text-neutral-500">Indique colegas e ganhe desconto nas suas locações.</p>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-3 gap-2 text-center">
          <div className="rounded-2xl bg-neutral-50 p-3">
            <p className="text-2xl font-bold text-neutral-900">{dados.alugaram}</p>
            <p className="text-[11px] text-neutral-500">alugaram</p>
          </div>
          <div className="rounded-2xl bg-emerald-50 p-3">
            <p className="text-2xl font-bold text-emerald-700">{disponiveis.length}</p>
            <p className="text-[11px] text-emerald-700">vouchers para usar</p>
          </div>
          <div className="rounded-2xl bg-neutral-50 p-3">
            <p className="text-2xl font-bold text-neutral-900">{usados.length}</p>
            <p className="text-[11px] text-neutral-500">já usados</p>
          </div>
        </div>

        <div className="mt-4 rounded-2xl border border-brand-teal/25 bg-brand-teal/5 p-3.5">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-neutral-900">
            <TrendingUp size={16} className="text-brand-teal-dark" />
            {nivel.noNivel
              ? `Você chegou lá: cada nova indicação que alugar vale ${PERCENTUAL_INDICACAO_NIVEL}%`
              : `Faltam ${nivel.faltam} ${nivel.faltam === 1 ? "indicação" : "indicações"} para cada uma valer ${PERCENTUAL_INDICACAO_NIVEL}%`}
          </p>
          <div className="mt-2 flex gap-1.5">
            {Array.from({ length: INDICACOES_PARA_SUBIR - 1 }, (_, i) => (
              <span key={i} className={`h-2 flex-1 rounded-full ${i < progresso ? "bg-brand-teal" : "bg-neutral-200"}`} />
            ))}
          </div>
          <p className="mt-2 text-[11.5px] leading-relaxed text-neutral-600">
            Cada colega que você indicar e fizer a primeira locação vale {PERCENTUAL_INDICACAO}% de desconto na sua próxima locação. Da{" "}
            {INDICACOES_PARA_SUBIR}ª em diante, vale {PERCENTUAL_INDICACAO_NIVEL}%. Só conta quem alugar, e sua colega também ganha {PERCENTUAL_INDICACAO}% na
            primeira locação dela.
          </p>
        </div>

        <div className="mt-4 flex gap-2">
          <button onClick={compartilhar} className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 text-sm font-semibold text-white">
            <Send size={16} /> Indicar uma colega
          </button>
          <button onClick={copiar} aria-label="Copiar convite" className="flex min-h-12 items-center justify-center gap-1.5 rounded-2xl border border-neutral-200 px-4 text-sm text-neutral-700">
            {copiado ? <Check size={16} className="text-emerald-600" /> : <Copy size={16} />} {copiado ? "Copiado" : "Copiar"}
          </button>
        </div>
      </div>

      <section className="cartao p-4">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-neutral-900">
          <Ticket size={16} className="text-emerald-600" /> Vouchers disponíveis
        </p>
        {disponiveis.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-500">Nenhum agora. Quando uma colega indicada alugar, o voucher aparece aqui.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {disponiveis.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-emerald-800">{pct(d.percentual)} de desconto</p>
                  <p className="text-[11.5px] text-emerald-700">
                    {d.tipo === "indicado" ? "Por ter sido indicada" : `Por indicar ${d.outro ?? "uma colega"}`} ·{" "}
                    {textoVencimento(diasParaVencer(d.valido_ate, hoje), d.valido_ate)}
                  </p>
                </div>
                <span className="flex-shrink-0 rounded-full bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-700">Disponível</span>
              </li>
            ))}
          </ul>
        )}
        {disponiveis.length > 1 && <p className="mt-2 text-[11px] text-neutral-500">Um voucher por locação. O que vence primeiro é usado primeiro.</p>}
      </section>

      <section className="cartao p-4">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-neutral-900">
          <UserRound size={16} className="text-brand-teal-dark" /> Quem você indicou
        </p>
        {dados.indicadas.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-500">Ninguém ainda. Toque em &quot;Indicar uma colega&quot; para mandar seu link.</p>
        ) : (
          <ul className="mt-2 divide-y divide-neutral-100">
            {dados.indicadas.map((p, i) => (
              <li key={`${p.nome}-${i}`} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-neutral-900">{p.nome}</p>
                  <p className="text-[11.5px] text-neutral-500">Indicada em {br(p.desde)}</p>
                </div>
                {p.alugou_em ? (
                  <span className="flex-shrink-0 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-700">
                    Alugou{p.percentual ? ` · +${pct(p.percentual)}` : ""}
                  </span>
                ) : (
                  <span className="flex flex-shrink-0 items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-700">
                    <Clock size={12} /> Ainda não alugou
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {(usados.length > 0 || vencidos.length > 0) && (
        <section className="cartao p-4">
          <p className="text-sm font-semibold text-neutral-900">Vouchers já usados</p>
          <ul className="mt-2 divide-y divide-neutral-100">
            {usados.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm text-neutral-800">
                    {pct(d.percentual)} {d.tipo === "indicado" ? "por ter sido indicada" : `por indicar ${d.outro ?? "uma colega"}`}
                  </p>
                  <p className="text-[11.5px] text-neutral-500">Usado na locação de {br(d.usado_na_locacao ?? d.usado_em)}</p>
                </div>
                <span className="flex-shrink-0 rounded-full bg-neutral-100 px-2.5 py-1 text-[11px] font-bold text-neutral-600">Usado</span>
              </li>
            ))}
            {vencidos.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 py-2.5 opacity-70">
                <div className="min-w-0">
                  <p className="text-sm text-neutral-700">{pct(d.percentual)} de desconto</p>
                  <p className="text-[11.5px] text-neutral-500">Venceu em {br(d.valido_ate)}</p>
                </div>
                <span className="flex-shrink-0 rounded-full bg-neutral-100 px-2.5 py-1 text-[11px] font-bold text-neutral-500">Vencido</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
