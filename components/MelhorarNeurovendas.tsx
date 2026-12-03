"use client";

// Botão "Melhorar com neurovendas" (03/12/2026, pedido do dono). Manda o texto
// à função assistente (modo "reescrever", guia em
// supabase/functions/assistente/neurovendas.ts) e mostra a versão sugerida
// para o dono usar ou descartar. Nada é trocado sem o toque em "Usar este texto".

import { useState } from "react";
import { Check, Loader2, Sparkles, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { mensagemDeErro } from "@/app/(app)/assistente/mensagem-erro";

export default function MelhorarNeurovendas({
  texto,
  situacao,
  variaveis,
  limite = 600,
  onUsar,
}: {
  texto: string;
  /** Para quem e para quê é a mensagem (ex.: "campanha para clientes que já alugaram"). */
  situacao: string;
  /** Variáveis que o texto pode usar, sem chaves. */
  variaveis: string[];
  limite?: number;
  onUsar: (novo: string) => void;
}) {
  const [carregando, setCarregando] = useState(false);
  const [sugestao, setSugestao] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  async function melhorar() {
    if (!texto.trim()) {
      setErro("Escreva a mensagem primeiro, do seu jeito. Depois eu melhoro.");
      return;
    }
    setCarregando(true);
    setErro(null);
    setSugestao(null);
    const { data, error } = await createClient().functions.invoke("assistente", {
      body: { modo: "reescrever", texto, situacao, variaveis, limite },
    });
    setCarregando(false);
    if (error) {
      setErro(await mensagemDeErro(error, "Não consegui melhorar agora. Confira a internet e tente de novo."));
      return;
    }
    if (!data?.texto) {
      setErro("A IA não devolveu texto. Tente de novo.");
      return;
    }
    setSugestao(String(data.texto));
  }

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={melhorar}
        disabled={carregando}
        className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-violet-50 px-3 text-[13px] font-semibold text-violet-700 ring-1 ring-violet-200 active:bg-violet-100 disabled:opacity-60"
      >
        {carregando ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
        {carregando ? "Melhorando..." : sugestao ? "Gerar outra versão" : "Melhorar com neurovendas"}
      </button>
      {erro && <p className="mt-1.5 text-xs text-rose-700">{erro}</p>}
      {sugestao && (
        <div className="mt-2 rounded-2xl border border-violet-200 bg-violet-50/60 p-3">
          <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-violet-700">Versão sugerida</p>
          <p className="mt-1 whitespace-pre-wrap text-[13.5px] leading-relaxed text-neutral-800">{sugestao}</p>
          <p className="mt-1 text-right text-[10.5px] text-neutral-400">{sugestao.length} caracteres</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => {
                onUsar(sugestao);
                setSugestao(null);
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-violet-600 px-3 py-2 text-sm font-semibold text-white"
            >
              <Check size={15} /> Usar este texto
            </button>
            <button
              type="button"
              onClick={() => setSugestao(null)}
              className="flex items-center justify-center gap-1 rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-600"
            >
              <X size={15} /> Descartar
            </button>
          </div>
          <p className="mt-1.5 text-[11px] text-neutral-500">Confira datas e valores antes de enviar. Você pode editar depois de usar.</p>
        </div>
      )}
    </div>
  );
}
