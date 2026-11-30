"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Calculator, Download, ImageIcon, Loader2, RotateCcw, Share2, TrendingUp } from "lucide-react";
import { Folha } from "@/components/planejador/Partes";
import { formatCurrency } from "@/lib/format";
import type { Plano } from "@/lib/planejador";
import { TAXAS_PADRAO, aplicarQuantidades, areasParaCusto, custoDisparos, faturamentoCobrado, lerTaxa, lerValor, lucroPorFaixa, type ModoCobranca } from "@/lib/custo-disparos";
import { carregarFotosAreas, drawCustoDisparos } from "@/lib/custo-disparos-imagem";

const fmt = (n: number) => n.toLocaleString("pt-BR");
const rotuloTaxa = (t: number) => `R$ ${t.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;

/**
 * Custos de disparos: pega o que foi distribuído no planejamento e multiplica pelo valor por
 * disparo (0,12, 0,10, 0,07 ou outro). Dá para trocar a quantidade de cada área aqui e ver o
 * custo final mudar; só vai para o planejamento se tocar em "Aplicar no planejamento".
 */
export default function CustoDisparos({
  aberta,
  onFechar,
  plano,
  podeAplicar,
  onAplicar,
  mostrarLucro = true,
  focoLucro = false,
}: {
  /** Aberta pelo botão flutuante "Seu lucro": rola até o lucro e põe o cursor no valor. */
  focoLucro?: boolean;
  /** "Seu lucro" (29/11/2026): no portal, só com o recurso "lucro-planejador" liberado. */
  mostrarLucro?: boolean;
  aberta: boolean;
  onFechar: () => void;
  plano: Plano;
  podeAplicar: boolean;
  onAplicar: (quantidades: Record<string, number>) => void;
}) {
  const areas = useMemo(() => areasParaCusto(plano), [plano]);
  const [outra, setOutra] = useState("");
  const [qtd, setQtd] = useState<Record<string, string>>({});
  // Seu lucro: quanto ela cobra do paciente (valor total ou preço por disparo).
  const [modo, setModo] = useState<ModoCobranca>("total");
  const [cobranca, setCobranca] = useState("");
  const lucroRef = useRef<HTMLElement>(null);
  const cobrancaRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!aberta || !focoLucro || !mostrarLucro) return;
    const t = setTimeout(() => {
      lucroRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      if (!cobrancaRef.current?.value) cobrancaRef.current?.focus({ preventScroll: true });
    }, 350);
    return () => clearTimeout(t);
  }, [aberta, focoLucro, mostrarLucro]);

  // Cada vez que abre (ou o plano muda por fora), volta às quantidades do planejamento.
  useEffect(() => {
    if (!aberta) return;
    setQtd(Object.fromEntries(areas.map((a) => [a.id, String(a.disparos)])));
  }, [aberta, areas]);
  // Ao abrir, o valor total já vem do "Valor do procedimento" do planejamento, se houver.
  useEffect(() => {
    if (!aberta) return;
    const v = lerValor(plano.valorProc || "");
    if (v > 0) {
      setModo("total");
      setCobranca(v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aberta]);

  const [imagem, setImagem] = useState<{ url: string; arquivo: File | null } | null>(null);
  const [gerando, setGerando] = useState(false);
  const [nota, setNota] = useState<string | null>(null);

  useEffect(() => {
    if (!aberta) {
      setImagem(null);
      setNota(null);
    }
  }, [aberta]);

  const numero = (id: string) => Math.max(0, Math.round(Number((qtd[id] ?? "").replace(/\D/g, "")) || 0));
  const linhas = areas.map((a) => ({ ...a, novo: numero(a.id), mudou: numero(a.id) !== a.disparos }));
  const totalAtual = linhas.reduce((t, l) => t + l.disparos, 0);
  const totalNovo = linhas.reduce((t, l) => t + l.novo, 0);
  const mudou = linhas.some((l) => l.mudou);
  const taxaOutra = lerTaxa(outra);
  const taxas = taxaOutra > 0 && !TAXAS_PADRAO.includes(taxaOutra) ? [...TAXAS_PADRAO, taxaOutra] : TAXAS_PADRAO;
  const valorCobranca = modo === "total" ? lerValor(cobranca) : lerTaxa(cobranca);
  const faturamento = faturamentoCobrado(modo, valorCobranca, totalNovo);
  const lucros = lucroPorFaixa(totalNovo, faturamento, taxas);
  async function gerarImagem() {
    setGerando(true);
    setNota(null);
    try {
      const mudadas = Object.fromEntries(linhas.filter((l) => l.mudou).map((l) => [l.id, l.novo]));
      const simulado = aplicarQuantidades(plano, mudadas);
      const fotos = await carregarFotosAreas(simulado);
      const canvas = drawCustoDisparos(simulado, taxas, fotos);
      const url = canvas.toDataURL("image/png");
      const arquivo = await new Promise<File | null>((ok) => canvas.toBlob((b) => ok(b ? new File([b], "custo-disparos-hipro.png", { type: "image/png" }) : null), "image/png"));
      setImagem({ url, arquivo });
    } catch {
      setNota("Não consegui montar a imagem. Tente de novo.");
    } finally {
      setGerando(false);
    }
  }

  function baixar() {
    if (!imagem) return;
    const a = document.createElement("a");
    a.href = imagem.url;
    a.download = "custo-disparos-hipro.png";
    a.click();
  }

  async function enviar() {
    if (!imagem?.arquivo) return baixar();
    if ("canShare" in navigator && navigator.canShare({ files: [imagem.arquivo] })) {
      try {
        await navigator.share({ files: [imagem.arquivo], title: "Planejamento HIPRO: custo dos disparos" });
        return;
      } catch (e) {
        if ((e as Error)?.name === "AbortError") return;
      }
    }
    baixar();
    setNota("Baixei a imagem. Mande pelo WhatsApp ou pelo que preferir.");
  }

  const entrada = "w-28 rounded-xl bg-white px-3 py-2 text-right text-[15px] font-bold tabular-nums text-neutral-900 ring-1 ring-neutral-200 outline-none focus:ring-2 focus:ring-brand-teal";

  return (
    <Folha
      aberta={aberta}
      onFechar={onFechar}
      titulo="Custos de disparos"
      rodape={
        !imagem && podeAplicar && mudou ? (
          <div className="flex gap-2">
            <button type="button" onClick={() => setQtd(Object.fromEntries(areas.map((a) => [a.id, String(a.disparos)])))} className="flex items-center justify-center gap-1.5 rounded-2xl bg-white px-4 py-3 text-sm font-bold text-neutral-700 ring-1 ring-neutral-200">
              <RotateCcw size={15} /> Voltar
            </button>
            <button
              type="button"
              onClick={() => {
                onAplicar(Object.fromEntries(linhas.filter((l) => l.mudou).map((l) => [l.id, l.novo])));
                onFechar();
              }}
              className="flex flex-1 items-center justify-center rounded-2xl bg-brand-gradient py-3 text-sm font-bold text-white shadow-glow-teal"
            >
              Aplicar no planejamento
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="space-y-4 pb-2">
        {imagem ? (
          <div className="space-y-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={imagem.url} alt="Distribuição por área e cálculo do valor total" className="w-full rounded-2xl border border-neutral-200" />
            {nota && <p className="text-xs text-brand-teal-dark">{nota}</p>}
            <div className="grid grid-cols-3 gap-2">
              <button type="button" onClick={() => setImagem(null)} className="flex items-center justify-center gap-1.5 rounded-2xl bg-white py-3 text-sm font-bold text-neutral-700 ring-1 ring-neutral-200">
                <ArrowLeft size={15} /> Voltar
              </button>
              <button type="button" onClick={baixar} className="flex items-center justify-center gap-1.5 rounded-2xl bg-white py-3 text-sm font-bold text-neutral-700 ring-1 ring-neutral-200">
                <Download size={15} /> Baixar
              </button>
              <button type="button" onClick={enviar} className="flex items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 py-3 text-sm font-bold text-white">
                <Share2 size={15} /> Enviar
              </button>
            </div>
          </div>
        ) : areas.length === 0 ? (
          <p className="rounded-2xl bg-neutral-50 p-5 text-center text-sm text-neutral-500">Distribua os disparos nas áreas para ver o custo.</p>
        ) : (
          <>
            <div className="rounded-3xl bg-gradient-to-br from-[#05302d] via-[#0b6b63] to-[#1fae9f] p-4 text-white">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.16em] text-teal-100">
                <Calculator size={13} /> Total distribuído
              </p>
              <p className="mt-1 text-[1.75rem] font-black tabular-nums leading-tight">
                {fmt(totalNovo)} <span className="text-base font-bold text-teal-100">disparos</span>
              </p>
              {mudou && <p className="text-[12.5px] text-teal-100">no planejamento: {fmt(totalAtual)}</p>}
              <div className={`mt-3 grid gap-1.5 text-center ${taxas.length > 3 ? "grid-cols-2" : "grid-cols-3"}`}>
                {taxas.map((t) => (
                  <div key={t} className="rounded-2xl bg-white/15 px-1 py-2.5">
                    <p className="text-[11px] font-semibold text-teal-100">× {rotuloTaxa(t)}</p>
                    <p className="text-[17px] font-black tabular-nums">{formatCurrency(custoDisparos(totalNovo, t))}</p>
                  </div>
                ))}
              </div>
            </div>

            {mostrarLucro && (
              <section ref={lucroRef} className="scroll-mt-4 space-y-3 rounded-3xl bg-gradient-to-br from-emerald-50 to-white p-4 ring-2 ring-emerald-400 shadow-[0_8px_24px_-12px_rgba(5,150,105,0.45)]">
                <div>
                  <p className="flex items-center gap-2 text-base font-black text-neutral-900">
                    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-600 text-white">
                      <TrendingUp size={17} />
                    </span>
                    Seu lucro
                  </p>
                  <p className="text-xs text-neutral-500">Quanto você cobra do paciente, menos o custo dos disparos em cada faixa.</p>
                </div>
                <div className="grid grid-cols-2 gap-1 rounded-2xl bg-neutral-100 p-1">
                  {(["total", "disparo"] as ModoCobranca[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        setModo(m);
                        setCobranca("");
                      }}
                      className={`min-h-10 rounded-xl text-sm font-bold ${modo === m ? "bg-white text-neutral-900 shadow-sm" : "text-neutral-500"}`}
                    >
                      {m === "total" ? "Valor total" : "Por disparo"}
                    </button>
                  ))}
                </div>
                <label className="block">
                  <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
                    {modo === "total" ? "Quanto você cobra do paciente (R$)" : "Quanto você cobra por disparo (R$)"}
                  </span>
                  <input
                    ref={cobrancaRef}
                    inputMode="decimal"
                    value={cobranca}
                    placeholder={modo === "total" ? "Ex.: 3.000,00" : "Ex.: 0,25"}
                    onChange={(e) => setCobranca(e.target.value.replace(/[^\d,.]/g, ""))}
                    className="w-full rounded-xl bg-white px-3.5 py-2.5 text-[15px] font-bold tabular-nums text-neutral-900 ring-1 ring-neutral-200 outline-none focus:ring-2 focus:ring-brand-teal"
                  />
                </label>
                {faturamento > 0 ? (
                  <>
                    <p className="text-sm text-neutral-700">
                      Faturamento: <b className="tabular-nums text-neutral-900">{formatCurrency(faturamento)}</b>
                      {modo === "disparo" && (
                        <span className="text-neutral-500">
                          {" "}
                          ({fmt(totalNovo)} × {rotuloTaxa(valorCobranca)})
                        </span>
                      )}
                    </p>
                    <div className="space-y-1.5">
                      {lucros.map((l) => (
                        <div key={l.taxa} className="rounded-2xl bg-neutral-50 px-3 py-2.5 ring-1 ring-neutral-200/70">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-neutral-600">Custo de {rotuloTaxa(l.taxa)} por disparo</span>
                            <span className={`text-[17px] font-black tabular-nums ${l.lucro >= 0 ? "text-emerald-700" : "text-rose-600"}`}>{formatCurrency(l.lucro)}</span>
                          </div>
                          <p className="mt-0.5 text-[11.5px] tabular-nums text-neutral-500">
                            {formatCurrency(l.faturamento)} - {formatCurrency(l.custo)} de disparos
                            {l.margem !== null ? ` · ${l.lucro >= 0 ? "lucro" : "prejuízo"} de ${Math.abs(l.margem)}%` : ""}
                          </p>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-neutral-400">Digite o valor para ver o faturamento e o lucro líquido em cada faixa.</p>
                )}
              </section>
            )}

            <button type="button" onClick={gerarImagem} disabled={gerando} className="flex w-full items-center justify-center gap-2 rounded-2xl bg-brand-gradient py-3.5 text-sm font-bold text-white shadow-glow-teal disabled:opacity-60">
              {gerando ? <Loader2 size={16} className="animate-spin" /> : <ImageIcon size={16} />} {gerando ? "Montando a imagem..." : "Gerar imagem para enviar"}
            </button>
            {nota && <p className="text-xs text-rose-600">{nota}</p>}

            <label className="block">
              <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-neutral-500">Outro valor por disparo (opcional)</span>
              <input
                inputMode="decimal"
                value={outra}
                placeholder="Ex.: 0,09"
                onChange={(e) => setOutra(e.target.value.replace(/[^\d,.]/g, ""))}
                className="w-full rounded-xl bg-white px-3.5 py-2.5 text-[15px] text-neutral-900 ring-1 ring-neutral-200 outline-none focus:ring-2 focus:ring-brand-teal"
              />
            </label>

            <div className="space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">Por área (dá para mudar a quantidade)</p>
              {linhas.map((l) => (
                <div key={l.id} className={`rounded-2xl p-2.5 ring-1 ${l.mudou ? "bg-amber-50/70 ring-amber-200" : "bg-neutral-50 ring-neutral-200/70"}`}>
                  <div className="flex items-center gap-2">
                    <p className="min-w-0 flex-1 truncate text-sm font-bold text-neutral-900">{l.nome}</p>
                    <input
                      inputMode="numeric"
                      value={qtd[l.id] === undefined ? "" : fmt(numero(l.id))}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => setQtd((q) => ({ ...q, [l.id]: e.target.value.replace(/\D/g, "") }))}
                      className={entrada}
                      aria-label={`Disparos de ${l.nome}`}
                    />
                  </div>
                  <p className="mt-1 text-[11.5px] tabular-nums text-neutral-500">
                    {TAXAS_PADRAO.map((t) => `${rotuloTaxa(t)}: ${formatCurrency(custoDisparos(l.novo, t))}`).join(" · ")}
                  </p>
                </div>
              ))}
            </div>
            {podeAplicar && <p className="text-center text-[11px] text-neutral-400">Mudar a quantidade aqui só simula. Para levar ao planejamento, toque em Aplicar.</p>}
          </>
        )}
      </div>
    </Folha>
  );
}
