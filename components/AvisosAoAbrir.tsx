"use client";

// Cartões de avisos ao abrir o app (03/12/2026, pedido do dono). Na primeira
// tela da sessão, os avisos do "Precisa de você" aparecem por cima, um por vez,
// urgentes primeiro: "Resolver agora" abre a lista do que o aviso avisa,
// "Lembrar amanhã" tira aquele tipo de aviso dos cartões até amanhã e o X fecha
// (voltam na próxima vez que o app abrir). Depois de resolver um, a pílula
// "Próximo aviso" fica no canto para seguir. Regras em lib/avisos-ao-abrir.ts.

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { ArrowRight, BellRing, ChevronLeft, ChevronRight, Clock, X } from "lucide-react";
import { IconeChip } from "@/components/ui/Visual";
import { ICONES, type AvisoDash } from "@/components/dashboard/PrecisaDeVoce";
import { hojeLocal } from "@/lib/period";
import { CHAVE_ADIADOS, CHAVE_SESSAO, avisosParaCartoes, deveAbrirCartoes, lerAdiados } from "@/lib/avisos-ao-abrir";

const NIVEL = {
  urgente: { rotulo: "Urgente", cor: "bg-rose-50 text-rose-700", faixa: "bg-rose-500" },
  atencao: { rotulo: "Atenção", cor: "bg-amber-50 text-amber-700", faixa: "bg-amber-400" },
  info: { rotulo: "Para saber", cor: "bg-teal-50 text-teal-700", faixa: "bg-brand-teal" },
} as const;

export default function AvisosAoAbrir() {
  const router = useRouter();
  const pathname = usePathname();
  const [avisos, setAvisos] = useState<AvisoDash[]>([]);
  const [indice, setIndice] = useState(0);
  const [fase, setFase] = useState<"fechado" | "aberto" | "pilula">("fechado");

  useEffect(() => {
    let cancelado = false;
    const marcar = () => {
      try {
        sessionStorage.setItem(CHAVE_SESSAO, "1");
      } catch {
        // sem armazenamento da aba
      }
    };
    try {
      if (sessionStorage.getItem(CHAVE_SESSAO)) return;
    } catch {
      return;
    }
    if (!deveAbrirCartoes(window.location.pathname, window.location.search)) {
      marcar();
      return;
    }
    (async () => {
      try {
        const r = await fetch("/api/pendencias?lista=1", { cache: "no-store" });
        if (cancelado) return;
        marcar();
        if (!r.ok) return;
        const dados = await r.json();
        const lista = avisosParaCartoes(Array.isArray(dados?.avisos) ? dados.avisos : [], lerAdiados(localStorage.getItem(CHAVE_ADIADOS), hojeLocal()));
        if (cancelado || !lista.length) return;
        setAvisos(lista);
        setIndice(0);
        setTimeout(() => !cancelado && setFase("aberto"), 500);
      } catch {
        // sem rede: os avisos continuam no Dashboard e no sino
      }
    })();
    return () => {
      cancelado = true;
    };
    // Só na abertura do app.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Entrou no Pessoal: os cartões da Harmonize somem.
  useEffect(() => {
    if (pathname?.startsWith("/pessoal")) setFase("fechado");
  }, [pathname]);

  if (fase === "fechado" || !avisos.length) return null;
  const atual = avisos[Math.min(indice, avisos.length - 1)];

  function tirar(i: number) {
    const resto = avisos.filter((_, k) => k !== i);
    setAvisos(resto);
    setIndice((x) => Math.min(x, Math.max(0, resto.length - 1)));
    return resto;
  }

  function resolver() {
    const destino = atual.href;
    const resto = tirar(indice);
    setFase(resto.length ? "pilula" : "fechado");
    router.push(destino);
  }

  function lembrarAmanha() {
    try {
      const adiados = lerAdiados(localStorage.getItem(CHAVE_ADIADOS), hojeLocal());
      adiados[atual.id] = hojeLocal();
      localStorage.setItem(CHAVE_ADIADOS, JSON.stringify(adiados));
    } catch {
      // sem armazenamento: só tira desta vez
    }
    const resto = avisos.filter((a) => a.id !== atual.id);
    setAvisos(resto);
    setIndice((x) => Math.min(x, Math.max(0, resto.length - 1)));
    if (!resto.length) setFase("fechado");
  }

  if (fase === "pilula") {
    return (
      <div className="pointer-events-auto fixed bottom-24 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full bg-neutral-900 py-1 pl-1 pr-2 text-white shadow-lg md:bottom-6">
        <button onClick={() => setFase("aberto")} className="flex items-center gap-2 rounded-full px-3 py-2 text-sm font-semibold">
          <BellRing size={16} /> Próximo aviso ({avisos.length})
        </button>
        <button onClick={() => setFase("fechado")} aria-label="Fechar" className="rounded-full p-1.5 text-white/70">
          <X size={15} />
        </button>
      </div>
    );
  }

  const nivel = NIVEL[atual.nivel] ?? NIVEL.info;
  const visual = ICONES[atual.icone] ?? ICONES.conversa;
  const urgentes = avisos.filter((a) => a.nivel === "urgente").length;

  return createPortal(
    <div className="fixed inset-0 z-[65] flex items-end justify-center bg-black/45 p-3 sm:items-center" onClick={() => setFase("pilula")}>
      <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className={`h-1.5 ${nivel.faixa}`} />
        <div className="p-5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[13px] font-bold uppercase tracking-[0.06em] text-slate-600">
              Precisa de você <span className="text-slate-400">· {Math.min(indice, avisos.length - 1) + 1} de {avisos.length}</span>
            </p>
            <button onClick={() => setFase("fechado")} aria-label="Fechar avisos" className="rounded-full p-1.5 text-neutral-400 hover:bg-neutral-100">
              <X size={18} />
            </button>
          </div>
          {urgentes > 0 && (
            <p className="mt-1 text-xs font-semibold text-rose-600">
              {urgentes} {urgentes === 1 ? "urgente" : "urgentes"}
            </p>
          )}

          <div className="mt-4 flex items-start gap-3">
            <IconeChip icone={visual.icone} cor={visual.cor} tamanho="lg" />
            <div className="min-w-0">
              <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-bold ${nivel.cor}`}>{nivel.rotulo}</span>
              <p className="mt-1.5 text-[17px] font-bold leading-snug text-slate-900">{atual.texto}</p>
              {atual.detalhe && <p className="mt-1 text-sm leading-relaxed text-neutral-600">{atual.detalhe}</p>}
            </div>
          </div>

          <button
            onClick={resolver}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-2xl bg-neutral-900 px-4 py-3.5 text-[15px] font-semibold text-white"
          >
            Resolver agora <ArrowRight size={17} />
          </button>
          <div className="mt-2 flex items-center justify-between gap-2">
            <button
              onClick={() => setIndice((x) => Math.max(0, x - 1))}
              disabled={indice === 0}
              aria-label="Aviso anterior"
              className="rounded-xl border border-neutral-200 p-2.5 text-neutral-600 disabled:opacity-30"
            >
              <ChevronLeft size={18} />
            </button>
            <button onClick={lembrarAmanha} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-neutral-200 px-3 py-2.5 text-sm text-neutral-700">
              <Clock size={15} /> Lembrar amanhã
            </button>
            <button
              onClick={() => setIndice((x) => Math.min(avisos.length - 1, x + 1))}
              disabled={indice >= avisos.length - 1}
              aria-label="Próximo aviso"
              className="rounded-xl border border-neutral-200 p-2.5 text-neutral-600 disabled:opacity-30"
            >
              <ChevronRight size={18} />
            </button>
          </div>
          {avisos.length > 1 && (
            <div className="mt-3 flex flex-wrap justify-center gap-1.5">
              {avisos.map((a, i) => (
                <span key={`${a.id}-${i}`} className={`h-1.5 rounded-full transition-all ${i === indice ? "w-5 bg-neutral-800" : "w-1.5 bg-neutral-300"}`} />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
