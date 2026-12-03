"use client";

// "Minhas indicações" (03/12/2026, pedido do dono): a cliente acompanha quem
// indicou, se já alugou (só conta quem alugou), os vouchers disponíveis, os já
// usados e o termômetro até os 15% (5ª indicada que alugou) e os 20% (10ª).
// "Indicar uma colega" manda a arte do presente (lib/indicacao-arte.ts) com o
// link dela. No portal só com o recurso "indicacoes-portal" liberado; o dono vê
// a prévia de qualquer cliente. Dados de minhas_indicacoes() / indicacoes_da_cliente().

import { useEffect, useState } from "react";
import { Check, Clock, Copy, Gift, Send, Sparkles, Ticket, Trophy, UserRound } from "lucide-react";
import {
  PERCENTUAL_INDICACAO,
  mensagemConviteColega,
  progressoIndicacoes,
  situacaoDesconto,
  textoVencimento,
  diasParaVencer,
  type ResumoIndicacoes,
} from "@/lib/indicacao";
import { carregarLogoBranca, drawArtePresenteColega } from "@/lib/indicacao-arte";

const br = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");
const pct = (n: number) => `${String(Number(n)).replace(".", ",")}%`;
const OURO = "linear-gradient(135deg, #ffe08a 0%, #f7c948 50%, #d99a14 100%)";

export default function MinhasIndicacoes({
  dados,
  erro,
  hoje,
  nome,
}: {
  dados: ResumoIndicacoes | null;
  erro?: string | null;
  hoje: string;
  /** Nome que sai na arte do presente ("Presente de Dra. Camila"). */
  nome?: string | null;
}) {
  const [copiado, setCopiado] = useState(false);
  const [arte, setArte] = useState<File | null>(null);
  const [animado, setAnimado] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setAnimado(true), 120);
    let ativo = true;
    carregarLogoBranca().then((logo) => {
      if (!ativo) return;
      drawArtePresenteColega(logo, nome ?? null).toBlob((b) => {
        if (b && ativo) setArte(new File([b], "presente-indicacao-harmonize.png", { type: "image/png" }));
      }, "image/png");
    });
    return () => {
      ativo = false;
      clearTimeout(t);
    };
  }, [nome]);

  if (erro || !dados) {
    return <p className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{erro ?? "Não consegui carregar suas indicações."}</p>;
  }
  const aguardando = dados.indicadas.filter((p) => !p.alugou_em).length;
  const prog = progressoIndicacoes(dados.alugaram, aguardando);
  const disponiveis = dados.descontos.filter((d) => situacaoDesconto(d, hoje) === "disponivel").sort((a, b) => a.valido_ate.localeCompare(b.valido_ate));
  const usados = dados.descontos.filter((d) => d.usado_em);
  const vencidos = dados.descontos.filter((d) => situacaoDesconto(d, hoje) === "vencido");
  const ganhos = dados.descontos.reduce((t, d) => t + Number(d.percentual || 0), 0);
  const link = typeof window !== "undefined" ? `${window.location.origin}/indicacao/${dados.codigo}` : `/indicacao/${dados.codigo}`;
  const texto = mensagemConviteColega(link);
  const largura = animado ? Math.max(prog.fracao * 100, prog.feitas ? 0 : 3) : 0;

  async function compartilhar() {
    try {
      if (arte && "canShare" in navigator && navigator.canShare({ files: [arte] })) {
        navigator.clipboard?.writeText(texto).catch(() => undefined);
        await navigator.share({ files: [arte], text: texto });
        return;
      }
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
      <div
        className="relative overflow-hidden rounded-[28px] p-5 text-white shadow-xl"
        style={{ background: "linear-gradient(150deg, #06303a 0%, #0e6f78 55%, #5b3f9e 100%)" }}
      >
        <div className="pointer-events-none absolute -right-16 -top-16 h-52 w-52 rounded-full" style={{ background: "radial-gradient(circle, rgba(81,211,218,0.45), transparent 70%)" }} />
        <div className="pointer-events-none absolute -bottom-20 -left-10 h-56 w-56 rounded-full" style={{ background: "radial-gradient(circle, rgba(247,201,72,0.22), transparent 70%)" }} />

        <div className="relative">
          <p className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-bold tracking-wide" style={{ background: "rgba(255,255,255,0.14)", color: "#9ff0f3" }}>
            <Gift size={13} /> INDIQUE E GANHE ATÉ 20%
          </p>
          <p className="mt-3 text-[26px] font-black leading-tight">{prog.titulo}</p>
          <p className="mt-1 text-sm leading-snug" style={{ color: "rgba(255,255,255,0.82)" }}>{prog.texto}</p>

          {/* Termômetro: 10% → 15% (4 que alugaram) → 20% (9 que alugaram). */}
          <div className="mt-6">
            <div className="relative h-5 rounded-full" style={{ background: "rgba(255,255,255,0.16)" }}>
              <div
                className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-1000 ease-out"
                style={{ width: `${largura}%`, background: "linear-gradient(90deg, #51d3da 0%, #9be7c4 45%, #f7c948 100%)", boxShadow: "0 0 18px rgba(247,201,72,0.55)" }}
              >
                {!prog.completo && (
                  <span className="absolute -right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full" style={{ background: "rgba(247,201,72,0.6)" }} />
                    <span className="relative h-4 w-4 rounded-full border-2 border-white" style={{ background: "#f7c948" }} />
                  </span>
                )}
              </div>
              {Array.from({ length: prog.meta - 1 }, (_, i) => (
                <span key={i} className="absolute top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ left: `${((i + 1) / prog.meta) * 100}%`, background: "rgba(255,255,255,0.55)" }} />
              ))}
              {prog.marcos.map((m) => (
                <span
                  key={m.percentual}
                  className="absolute top-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-[11px] font-black"
                  style={{
                    left: `${(m.posicao / prog.meta) * 100}%`,
                    background: m.atingido ? OURO : "rgba(6,48,58,0.85)",
                    color: m.atingido ? "#06303a" : "#f7c948",
                    border: "2px solid " + (m.atingido ? "#fff" : "#f7c948"),
                    boxShadow: m.atingido ? "0 0 16px rgba(247,201,72,0.8)" : "none",
                  }}
                >
                  {m.posicao === prog.meta ? <Trophy size={16} /> : `${m.percentual}%`}
                </span>
              ))}
            </div>
            <div className="relative mt-3 h-8 text-[11px] font-semibold" style={{ color: "rgba(255,255,255,0.75)" }}>
              <span className="absolute left-0">Início · 10%</span>
              {prog.marcos.map((m) => (
                <span
                  key={m.percentual}
                  className={`absolute whitespace-nowrap ${m.posicao === prog.meta ? "right-0 text-right" : "-translate-x-1/2 text-center"}`}
                  style={m.posicao === prog.meta ? { color: "#f7c948" } : { left: `${(m.posicao / prog.meta) * 100}%` }}
                >
                  {m.posicao + 1}ª indicação
                  <br />
                  vale {m.percentual}%
                </span>
              ))}
            </div>
          </div>

          {prog.dica && (
            <p className="mt-3 flex items-start gap-2 rounded-2xl p-3 text-[12.5px] leading-snug" style={{ background: "rgba(255,255,255,0.10)" }}>
              <Sparkles size={15} className="mt-0.5 flex-shrink-0" style={{ color: "#f7c948" }} />
              <span>{prog.dica}</span>
            </p>
          )}

          <div className="mt-4 grid grid-cols-3 gap-2 text-center">
            {[
              { n: dados.alugaram, r: "alugaram" },
              { n: disponiveis.length, r: disponiveis.length === 1 ? "voucher para usar" : "vouchers para usar", ouro: disponiveis.length > 0 },
              { n: `${prog.percentualAtual}%`, r: "vale a próxima" },
            ].map((x) => (
              <div key={x.r} className="rounded-2xl p-3" style={{ background: x.ouro ? OURO : "rgba(255,255,255,0.12)", color: x.ouro ? "#06303a" : "#fff" }}>
                <p className="text-2xl font-black">{x.n}</p>
                <p className="text-[11px] font-semibold" style={{ opacity: 0.85 }}>{x.r}</p>
              </div>
            ))}
          </div>
          {ganhos > 0 && (
            <p className="mt-2 text-center text-[12px]" style={{ color: "rgba(255,255,255,0.8)" }}>
              Você já conquistou {pct(ganhos)} em descontos com indicações.
            </p>
          )}

          <div className="mt-4 flex gap-2">
            <button
              onClick={compartilhar}
              className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl px-4 text-sm font-extrabold shadow-lg active:scale-[0.98]"
              style={{ background: OURO, color: "#06303a" }}
            >
              <Send size={17} /> Indicar uma colega
            </button>
            <button
              onClick={copiar}
              aria-label="Copiar convite"
              className="flex min-h-12 items-center justify-center gap-1.5 rounded-2xl px-4 text-sm font-semibold"
              style={{ background: "rgba(255,255,255,0.14)", color: "#fff" }}
            >
              {copiado ? <Check size={16} /> : <Copy size={16} />} {copiado ? "Copiado" : "Copiar"}
            </button>
          </div>
          <p className="mt-2 text-center text-[11.5px]" style={{ color: "rgba(255,255,255,0.72)" }}>
            Vai uma arte de presente com o seu nome e o seu link. Sua colega ganha {PERCENTUAL_INDICACAO}% na primeira locação.
          </p>
        </div>
      </div>

      <section className="cartao p-4">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-neutral-900">
          <Ticket size={16} className="text-amber-600" /> Vouchers disponíveis
        </p>
        {disponiveis.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-500">Nenhum agora. Quando uma colega indicada alugar, o voucher aparece aqui.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {disponiveis.map((d) => (
              <li key={d.id} className="flex items-center gap-3 rounded-2xl border-2 border-dashed border-amber-300 bg-amber-50 p-3">
                <span className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-2xl text-base font-black" style={{ background: OURO, color: "#06303a" }}>
                  {pct(d.percentual)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-amber-900">{pct(d.percentual)} de desconto na próxima locação</p>
                  <p className="text-[11.5px] text-amber-800">
                    {d.tipo === "indicado" ? "Por ter sido indicada" : `Por indicar ${d.outro ?? "uma colega"}`} ·{" "}
                    {textoVencimento(diasParaVencer(d.valido_ate, hoje), d.valido_ate)}
                  </p>
                </div>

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
