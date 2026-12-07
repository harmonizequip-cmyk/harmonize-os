"use client";

// Uma ação da IA do WhatsApp (wa_ia_acoes): o que ela fez ou sugeriu, com
// Desfazer (aplicada), Confirmar e Descartar (sugerida). Usada no cartão "O que
// a IA viu" da conversa e na tela "O que a IA fez".

import { useState } from "react";
import Link from "next/link";
import {
  CalendarHeart,
  CalendarX,
  Check,
  ClipboardCheck,
  FileCheck2,
  Filter,
  HandCoins,
  ListTodo,
  Loader2,
  StickyNote,
  Tag,
  Undo2,
  UserPlus,
  X,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { linkCliente, linkConversa } from "@/lib/atalhos";
import { ROTULO_STATUS_ACAO, botoesDaAcao, rotuloConfirmar, type AcaoIa, type TipoAcaoIa } from "@/lib/whatsapp-ia";
import { avisar, confirmar } from "@/components/Dialogos";

/** "07/12 15:20" no horário de Brasília. */
function quando(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = new Date(t - 3 * 3600 * 1000).toISOString();
  return `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11, 16)}`;
}

export const ICONE_ACAO: Record<TipoAcaoIa, typeof Check> = {
  datas_interesse: CalendarHeart,
  desistencia: CalendarX,
  funil: Filter,
  etiqueta: Tag,
  registro_conversa: ClipboardCheck,
  tarefa: ListTodo,
  promessa: HandCoins,
  comprovante: FileCheck2,
  anotacao: StickyNote,
  lead_novo: UserPlus,
};

const COR_STATUS: Record<AcaoIa["status"], string> = {
  aplicada: "bg-emerald-50 text-emerald-700",
  sugerida: "bg-sky-50 text-sky-700",
  confirmada: "bg-emerald-50 text-emerald-700",
  desfeita: "bg-neutral-100 text-neutral-500",
  descartada: "bg-neutral-100 text-neutral-500",
};

export default function AcaoIaLinha({
  acao,
  onMudou,
  somenteLeitura,
  nomeCliente,
  mostrarConversa,
}: {
  acao: AcaoIa;
  onMudou: (a: AcaoIa) => void;
  somenteLeitura?: boolean;
  nomeCliente?: string | null;
  mostrarConversa?: boolean;
}) {
  const [ocupado, setOcupado] = useState(false);
  const Icone = ICONE_ACAO[acao.tipo] ?? StickyNote;
  const apagada = acao.status === "desfeita" || acao.status === "descartada";
  const botoes = somenteLeitura ? [] : botoesDaAcao(acao);

  async function rodar(qual: "desfazer" | "confirmar" | "descartar") {
    if (ocupado) return;
    if (qual === "desfazer" && !(await confirmar({ titulo: "Desfazer?", texto: acao.resumo, confirmar: "Desfazer", perigo: true }))) return;
    setOcupado(true);
    const supabase = createClient();
    const rpc = qual === "desfazer" ? "wa_desfazer_acao_ia" : qual === "confirmar" ? "wa_confirmar_sugestao" : "wa_descartar_sugestao";
    const { data, error } = await supabase.rpc(rpc, { p_id: acao.id });
    setOcupado(false);
    if (error) {
      avisar(error.message, "erro");
      return;
    }
    const agora = new Date().toISOString();
    if (qual === "desfazer") onMudou({ ...acao, status: "desfeita", desfeita_em: agora });
    else if (qual === "descartar") onMudou({ ...acao, status: "descartada", resolvida_em: agora });
    else {
      const r = (data ?? {}) as { status?: AcaoIa["status"]; client_id?: string | null; referencia?: Record<string, unknown> };
      onMudou({ ...acao, status: r.status ?? "aplicada", client_id: r.client_id ?? acao.client_id, referencia: r.referencia ?? acao.referencia, resolvida_em: agora });
      if (acao.tipo === "lead_novo") avisar("Lead criado e ligado à conversa.");
    }
    window.dispatchEvent(new Event("harmonize:pendencias-mudou"));
  }

  return (
    <li className={`flex items-start gap-2.5 py-2.5 ${apagada ? "opacity-60" : ""}`}>
      <span className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-xl bg-neutral-100 text-neutral-600">
        <Icone size={16} />
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block text-[13.5px] font-semibold text-neutral-800 ${apagada ? "line-through" : ""}`}>{acao.resumo}</span>
        <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-neutral-500">
          <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold ${COR_STATUS[acao.status]}`}>{ROTULO_STATUS_ACAO[acao.status]}</span>
          <span>{quando(acao.created_at)}</span>
          {nomeCliente &&
            (acao.client_id ? (
              <Link href={linkCliente(acao.client_id)} className="font-semibold text-neutral-700 underline decoration-dotted underline-offset-2">
                {nomeCliente}
              </Link>
            ) : (
              <span className="font-semibold text-neutral-700">{nomeCliente}</span>
            ))}
          {mostrarConversa && (
            <Link href={linkConversa(acao.conversa_id)} className="font-semibold text-emerald-700">
              Ver conversa
            </Link>
          )}
        </span>
        {botoes.length > 0 && (
          <span className="mt-1.5 flex flex-wrap gap-1.5">
            {botoes.map((b) => (
              <button
                key={b}
                type="button"
                disabled={ocupado}
                onClick={() => rodar(b)}
                className={`inline-flex min-h-8 items-center gap-1 rounded-lg px-2.5 text-[12px] font-semibold disabled:opacity-50 ${
                  b === "confirmar" ? "bg-neutral-900 text-white" : "bg-white text-neutral-600 ring-1 ring-neutral-200"
                }`}
              >
                {ocupado ? <Loader2 size={13} className="animate-spin" /> : b === "desfazer" ? <Undo2 size={13} /> : b === "confirmar" ? <Check size={13} /> : <X size={13} />}
                {b === "desfazer" ? "Desfazer" : b === "confirmar" ? rotuloConfirmar(acao.tipo) : "Descartar"}
              </button>
            ))}
          </span>
        )}
      </span>
    </li>
  );
}
