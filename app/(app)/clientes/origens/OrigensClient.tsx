"use client";

// De onde vêm os clientes: um cartão por origem (Instagram, Google, Indicação...)
// com contatos, quem alugou, conversão, locações e quanto faturou. Tocar abre
// quem alugou daquela origem. No fim, quem alugou e está sem origem, para marcar.

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  Camera, ChevronDown, CircleDot, CircleHelp, Compass, Gift, Globe, Megaphone, MessageCircle, Search, TrendingUp, Trophy,
  type LucideIcon,
} from "lucide-react";
import { IconeChip, Pilula } from "@/components/ui/Visual";
import { LinkCliente } from "@/components/Atalhos";
import { formatCurrency } from "@/lib/format";
import { hojeLocal } from "@/lib/period";
import { usePreferencias } from "@/lib/usar-preferencias";
import { origensParaTela, rotuloDaOrigem } from "@/app/(app)/funil/NovoLeadModal";
import CompletarOrigem from "@/app/(app)/relatorios/CompletarOrigem";
import { inicioDaJanela, JANELAS, resumirOrigens, type JanelaOrigem } from "@/lib/origens-clientes";

export type PessoaOrigem = { id: string; nome: string; nomeCompleto: string; origem: string | null; criadoEm: string | null };

const ICONES: Record<string, { icone: LucideIcon; cor: string }> = {
  indicacao: { icone: Gift, cor: "#1F9E97" },
  instagram: { icone: Camera, cor: "#D9577E" },
  google: { icone: Search, cor: "#3B82F6" },
  site: { icone: Globe, cor: "#0E7490" },
  anuncio: { icone: Megaphone, cor: "#EA580C" },
  whatsapp: { icone: MessageCircle, cor: "#16A34A" },
  outro: { icone: CircleDot, cor: "#7C3AED" },
};
const SEM = { icone: CircleHelp, cor: "#94A3B8" };

const pct = (v: number) => `${Math.round(v * 100)}%`;

export default function OrigensClient({
  pessoas,
  locacoes,
  janela,
  erro,
}: {
  pessoas: PessoaOrigem[];
  locacoes: { clientId: string | null; valor: number }[];
  janela: JanelaOrigem;
  erro: string | null;
}) {
  const origens = origensParaTela(usePreferencias().listas.origens);
  const rotulo = (v: string) => (v ? rotuloDaOrigem(origens, v) : "Sem origem");
  const [aberta, setAberta] = useState<string | null>(null);

  const desde = inicioDaJanela(janela, hojeLocal());
  const resumo = useMemo(
    () => resumirOrigens(pessoas.map((p) => ({ id: p.id, origem: p.origem, criadoEm: p.criadoEm })), locacoes, desde),
    [pessoas, locacoes, desde]
  );
  // Por pessoa: locações e faturamento, para a lista de quem alugou.
  const porPessoa = useMemo(() => {
    const m = new Map<string, { n: number; valor: number }>();
    for (const l of locacoes) {
      if (!l.clientId) continue;
      const a = m.get(l.clientId) ?? { n: 0, valor: 0 };
      a.n += 1;
      a.valor += l.valor;
      m.set(l.clientId, a);
    }
    return m;
  }, [locacoes]);
  const semOrigemQueAlugaram = pessoas
    .filter((p) => !(p.origem ?? "").trim() && porPessoa.has(p.id))
    .map((p) => ({ id: p.id, name: p.nomeCompleto }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const maiorFaturado = Math.max(1, ...resumo.linhas.map((l) => l.faturado));

  return (
    <div className="space-y-4">
      <section className="cartao flex items-start gap-3 p-5">
        <IconeChip icone={Compass} cor="teal" tamanho="lg" />
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-bold text-neutral-900">De onde vêm os clientes</h1>
          <p className="mt-0.5 text-[13px] leading-snug text-neutral-500">
            Pela resposta do cadastro (&quot;Como conheceu a Harmonize?&quot;) ou pela origem que você marcou. Mostra qual canal traz
            mais gente que aluga e mais dinheiro, para você saber onde investir.
          </p>
        </div>
      </section>

      {erro && <p className="rounded-2xl bg-rose-50 p-4 text-sm text-rose-700 ring-1 ring-rose-200">{erro}</p>}

      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {JANELAS.map((j) => (
          <Link
            key={j.id}
            href={j.id === "tudo" ? "/clientes/origens" : `/clientes/origens?janela=${j.id}`}
            className={`whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs font-semibold ${
              j.id === janela ? "bg-neutral-900 text-white" : "bg-white text-neutral-600 ring-1 ring-neutral-200"
            }`}
          >
            {j.rotulo}
          </Link>
        ))}
      </div>
      {desde && <p className="-mt-2 text-[11px] text-neutral-500">Contatos que chegaram desde {desde.split("-").reverse().join("/")}; as locações contam todas as dessas pessoas.</p>}

      <div className="grid grid-cols-3 gap-2">
        {[
          ["Contatos", String(resumo.totalContatos)],
          ["Alugaram", `${resumo.totalAlugaram} (${pct(resumo.totalContatos ? resumo.totalAlugaram / resumo.totalContatos : 0)})`],
          ["Faturado", formatCurrency(resumo.totalFaturado)],
        ].map(([t, v]) => (
          <div key={t} className="cartao p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">{t}</p>
            <p className="mt-0.5 text-[15px] font-bold text-neutral-900">{v}</p>
          </div>
        ))}
      </div>

      {(resumo.maisFatura || resumo.melhorConversao) && (
        <section className="cartao space-y-2 p-4">
          {resumo.maisFatura && (
            <p className="flex items-start gap-2 text-[13px] text-neutral-700">
              <Trophy size={16} className="mt-0.5 flex-shrink-0 text-amber-500" />
              <span>
                <b>{rotulo(resumo.maisFatura.origem)}</b> é o canal que mais trouxe dinheiro: {formatCurrency(resumo.maisFatura.faturado)} (
                {pct(resumo.maisFatura.fatia)} do total).
              </span>
            </p>
          )}
          {resumo.melhorConversao && (
            <p className="flex items-start gap-2 text-[13px] text-neutral-700">
              <TrendingUp size={16} className="mt-0.5 flex-shrink-0 text-teal-600" />
              <span>
                <b>{rotulo(resumo.melhorConversao.origem)}</b> converte melhor: {pct(resumo.melhorConversao.conversao)} dos contatos
                alugaram ({resumo.melhorConversao.alugaram} de {resumo.melhorConversao.contatos}).
              </span>
            </p>
          )}
        </section>
      )}

      <div className="space-y-2.5">
        {resumo.linhas.length === 0 && !erro && <p className="cartao p-4 text-sm text-neutral-500">Nenhum contato neste período.</p>}
        {resumo.linhas.map((l) => {
          const vis = ICONES[l.origem] ?? (l.origem ? { icone: CircleDot, cor: "#64748B" } : SEM);
          const Icone = vis.icone;
          const aberto = aberta === l.origem;
          const quem = aberto
            ? pessoas
                .filter((p) => (p.origem ?? "").trim() === l.origem && (!desde || (p.criadoEm ?? "").slice(0, 10) >= desde) && porPessoa.has(p.id))
                .map((p) => ({ ...p, ...porPessoa.get(p.id)! }))
                .sort((a, b) => b.valor - a.valor)
            : [];
          return (
            <section key={l.origem || "sem"} className="cartao overflow-hidden">
              <button type="button" onClick={() => setAberta(aberto ? null : l.origem)} className="w-full p-4 text-left">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-2xl text-white" style={{ background: vis.cor }}>
                    <Icone size={19} strokeWidth={2} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-bold text-neutral-900">{rotulo(l.origem)}</p>
                    <p className="text-xs text-neutral-500">
                      {l.contatos} {l.contatos === 1 ? "contato" : "contatos"} · {l.alugaram} {l.alugaram === 1 ? "alugou" : "alugaram"} ({pct(l.conversao)})
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[15px] font-bold text-neutral-900">{formatCurrency(l.faturado)}</p>
                    <p className="text-[11px] text-neutral-500">{pct(l.fatia)} do total</p>
                  </div>
                  <ChevronDown size={16} className={`flex-shrink-0 text-neutral-400 transition ${aberto ? "rotate-180" : ""}`} />
                </div>
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-neutral-100">
                  <div className="h-full rounded-full" style={{ width: `${(l.faturado / maiorFaturado) * 100}%`, background: vis.cor }} />
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <Pilula cor="cinza">{l.locacoes} {l.locacoes === 1 ? "locação" : "locações"}</Pilula>
                  {l.alugaram > 0 && <Pilula cor="cinza">{formatCurrency(l.ticket)} por cliente</Pilula>}
                </div>
              </button>
              {aberto && (
                <div className="border-t border-neutral-100 px-4 py-3">
                  {quem.length === 0 ? (
                    <p className="text-xs text-neutral-500">Ninguém desta origem alugou ainda.</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {quem.map((p) => (
                        <li key={p.id} className="flex items-center justify-between gap-2 text-[13px]">
                          <LinkCliente id={p.id} className="min-w-0 truncate text-neutral-800">
                            {p.nomeCompleto}
                          </LinkCliente>
                          <span className="whitespace-nowrap text-xs text-neutral-500">
                            {p.n} × · <b className="text-neutral-800">{formatCurrency(p.valor)}</b>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>

      <CompletarOrigem clientes={semOrigemQueAlugaram} />
    </div>
  );
}
