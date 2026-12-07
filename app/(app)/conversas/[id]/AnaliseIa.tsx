"use client";

// Cartão "O que a IA viu" de uma conversa (etapa 2): resumo, temperatura,
// datas, o que travou, próximo passo, resposta sugerida (com "Usar", que põe o
// texto no campo de responder: quem manda é sempre você) e o que ela fez ou
// sugeriu, com Desfazer, Confirmar e Descartar.

import { useState } from "react";
import { ChevronDown, ChevronUp, Copy, Flame, Info, PencilLine, Snowflake, Sparkles, Thermometer, TriangleAlert } from "lucide-react";
import {
  ROTULO_TEMPERATURA,
  diaMes,
  type AcaoIa,
  type AnaliseGuardada,
  type Temperatura,
} from "@/lib/whatsapp-ia";
import type { ConversaWa } from "@/lib/whatsapp";
import { avisar } from "@/components/Dialogos";
import AcaoIaLinha from "../AcaoIaLinha";

const ROTULO_OBJECAO: Record<string, string> = {
  preco: "Preço",
  agenda_vazia: "Agenda vazia",
  momento_financeiro: "Momento financeiro",
  decide_com_outro: "Decide com outra pessoa",
  ja_tem_aparelho: "Já tem aparelho",
  distancia_data: "Distância ou data",
  taxa_reserva: "Taxa de reserva",
  sem_tempo: "Sem tempo",
  outro: "Outro",
};

const TEMP: Record<Temperatura, { cor: string; icone: typeof Flame }> = {
  quente: { cor: "bg-rose-50 text-rose-700", icone: Flame },
  morno: { cor: "bg-amber-50 text-amber-700", icone: Thermometer },
  frio: { cor: "bg-sky-50 text-sky-700", icone: Snowflake },
};

function quando(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = new Date(t - 3 * 3600 * 1000).toISOString();
  return `${s.slice(8, 10)}/${s.slice(5, 7)} às ${s.slice(11, 16)}`;
}

export default function AnaliseIa({
  conversa,
  acoes,
  onAcaoMudou,
  onUsar,
  somenteLeitura,
}: {
  conversa: ConversaWa;
  acoes: AcaoIa[];
  onAcaoMudou: (a: AcaoIa) => void;
  /** Põe o texto no campo de responder; nulo quando a janela de 24 h está fechada. */
  onUsar: ((texto: string) => void) | null;
  somenteLeitura?: boolean;
}) {
  const analise = (conversa.ia_analise ?? null) as AnaliseGuardada | null;
  const temSugestao = acoes.some((a) => a.status === "sugerida");
  const [aberto, setAberto] = useState(true);
  const [todas, setTodas] = useState(false);
  if (!analise && acoes.length === 0) return null;

  const temp = conversa.ia_temperatura ?? null;
  const T = temp ? TEMP[temp] : null;
  const visiveis = todas ? acoes : acoes.slice(0, 6);
  const resposta = analise?.resposta_sugerida ?? null;

  async function copiar(texto: string) {
    try {
      await navigator.clipboard.writeText(texto);
      avisar("Texto copiado.");
    } catch {
      avisar("Não consegui copiar.", "erro");
    }
  }

  return (
    <section className="cartao p-4">
      <button type="button" onClick={() => setAberto((a) => !a)} className="flex w-full items-center gap-2 text-left">
        <Sparkles size={17} className="flex-shrink-0 text-emerald-600" />
        <span className="min-w-0 flex-1">
          <span className="block text-[14.5px] font-bold text-neutral-900">O que a IA viu</span>
          {conversa.ia_analisada_em && <span className="block text-[11.5px] text-neutral-500">Lido em {quando(conversa.ia_analisada_em)}</span>}
        </span>
        {temp && T && (
          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${T.cor}`}>
            <T.icone size={12} /> {ROTULO_TEMPERATURA[temp]}
          </span>
        )}
        {temSugestao && <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-bold text-sky-700">Sugestões</span>}
        {aberto ? <ChevronUp size={17} className="text-neutral-400" /> : <ChevronDown size={17} className="text-neutral-400" />}
      </button>

      {aberto && (
        <div className="mt-3 space-y-3">
          {analise?.resumo && <p className="text-[13.5px] leading-relaxed text-neutral-700">{analise.resumo}</p>}
          {temp && conversa.ia_temperatura_motivo && (
            <p className="text-[12.5px] text-neutral-500">
              <span className="font-semibold text-neutral-700">{ROTULO_TEMPERATURA[temp]}:</span> {conversa.ia_temperatura_motivo}
            </p>
          )}

          {(analise?.datas?.length || analise?.objecoes?.length) ? (
            <div className="flex flex-wrap gap-1.5">
              {(analise?.datas ?? []).map((d) => (
                <span key={d} className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                  Pediu {diaMes(d)}
                </span>
              ))}
              {(analise?.objecoes ?? []).map((o) => (
                <span key={o} className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-700">
                  Travou: {ROTULO_OBJECAO[o] ?? o}
                </span>
              ))}
            </div>
          ) : null}

          {analise?.proximo_passo && (
            <p className="rounded-xl bg-neutral-50 px-3 py-2 text-[13px] text-neutral-700">
              <span className="font-semibold text-neutral-900">Próximo passo:</span> {analise.proximo_passo}
            </p>
          )}

          {(analise?.alertas ?? []).map((a) => (
            <p key={a} className="flex items-start gap-1.5 text-[12.5px] text-amber-800">
              <TriangleAlert size={14} className="mt-0.5 flex-shrink-0" /> {a}
            </p>
          ))}

          {resposta && (
            <div className="rounded-2xl border border-emerald-100 bg-emerald-50/50 p-3">
              <p className="text-[11.5px] font-bold uppercase tracking-wide text-emerald-700">Resposta sugerida</p>
              <p className="mt-1 whitespace-pre-wrap text-[13.5px] leading-relaxed text-neutral-800">{resposta}</p>
              {analise?.abordagem && (
                <p className="mt-2 flex items-start gap-1.5 text-[12px] text-neutral-500">
                  <Info size={13} className="mt-0.5 flex-shrink-0" /> Por que esta abordagem: {analise.abordagem}
                </p>
              )}
              {(analise?.conferencia ?? []).length > 0 && (
                <ul className="mt-2 space-y-0.5 text-[12px] text-amber-800">
                  {(analise?.conferencia ?? []).map((c) => (
                    <li key={c}>Conferência: {c}</li>
                  ))}
                </ul>
              )}
              {!somenteLeitura && (
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {onUsar ? (
                    <button
                      type="button"
                      onClick={() => onUsar(resposta)}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-[12.5px] font-semibold text-white"
                    >
                      <PencilLine size={14} /> Usar
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => copiar(resposta)}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-white px-3 text-[12.5px] font-semibold text-neutral-600 ring-1 ring-neutral-200"
                  >
                    <Copy size={14} /> Copiar
                  </button>
                </div>
              )}
              <p className="mt-1.5 text-[11px] text-neutral-500">A IA nunca manda: você revisa e envia.</p>
            </div>
          )}

          {acoes.length > 0 && (
            <div>
              <p className="text-[12px] font-bold uppercase tracking-wide text-neutral-500">O que ela fez e sugeriu</p>
              <ul className="divide-y divide-neutral-100">
                {visiveis.map((a) => (
                  <AcaoIaLinha key={a.id} acao={a} onMudou={onAcaoMudou} somenteLeitura={somenteLeitura} />
                ))}
              </ul>
              {acoes.length > visiveis.length && (
                <button type="button" onClick={() => setTodas(true)} className="mt-1 text-[12.5px] font-semibold text-neutral-500">
                  Ver as outras {acoes.length - visiveis.length}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
