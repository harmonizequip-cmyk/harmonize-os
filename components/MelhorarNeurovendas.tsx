"use client";

// Botão "Melhorar com neurovendas" (03/12/2026, pedido do dono). Manda o texto
// à função assistente (modo "reescrever", guia em
// supabase/functions/assistente/neurovendas.ts) e mostra a versão sugerida
// para o dono usar ou descartar. Nada é trocado sem o toque em "Usar este texto".
// Fase 1 (03/12/2026): mostra "Por que esta abordagem" e a conferência automática
// (lib/validar-mensagem.ts, a mesma que a função usa para pedir a correção).

import { useState } from "react";
import { AlertTriangle, Check, CircleCheck, Loader2, Sparkles, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { mensagemDeErro } from "@/app/(app)/assistente/mensagem-erro";
import { validarMensagem } from "@/lib/validar-mensagem";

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
  const [abordagem, setAbordagem] = useState<string | null>(null);
  const [original, setOriginal] = useState("");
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
    setOriginal(texto);
    setAbordagem(data.abordagem ? String(data.abordagem) : null);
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
          {abordagem && (
            <p className="mt-1 text-[12px] text-violet-800">
              <span className="font-semibold">Por que esta abordagem:</span> {abordagem}
            </p>
          )}
          <Conferencia texto={sugestao} original={original} variaveis={variaveis} limite={limite} />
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

function Conferencia({ texto, original, variaveis, limite }: { texto: string; original: string; variaveis: string[]; limite: number }) {
  const lista = validarMensagem(texto, { limite, variaveis, original });
  const falhas = lista.filter((c) => !c.ok);
  return (
    <div className="mt-2 rounded-xl bg-white/80 p-2.5">
      <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-neutral-500">Conferência automática</p>
      {falhas.length === 0 ? (
        <p className="mt-1 flex items-center gap-1.5 text-[12px] text-emerald-700">
          <CircleCheck size={14} /> Passou em tudo: tamanho, emojis, pergunta no fim, sem propaganda, sem número novo.
        </p>
      ) : (
        <ul className="mt-1 space-y-0.5">
          {falhas.map((c) => (
            <li key={c.id} className={`flex items-start gap-1.5 text-[12px] ${c.nivel === "erro" ? "text-rose-700" : "text-amber-700"}`}>
              <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" /> {c.texto}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
