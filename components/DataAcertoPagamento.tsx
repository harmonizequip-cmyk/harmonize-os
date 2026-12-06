"use client";

// Data de acerto nas Pendências (06/12/2026, pedido do dono): anotar quando a
// cliente disse que vai pagar, tudo ou uma parte. No dia nasce a tarefa
// "Conferir pagamento prometido". Regras em lib/promessa-pagamento.ts.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, MessageCircle, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { avisar, confirmar } from "@/components/Dialogos";
import { useSomenteLeitura } from "@/components/SomenteLeitura";
import { buildWhatsAppLink, formatCurrency } from "@/lib/format";
import { saudacaoCurta } from "@/lib/saudacao";
import { somarDias } from "@/lib/period";
import {
  lerValorPromessa,
  mensagemLembretePromessa,
  rotuloPromessa,
  situacaoPromessa,
  type PromessaPagamento,
} from "@/lib/promessa-pagamento";

const TOM: Record<string, string> = {
  ok: "border-emerald-200 bg-emerald-50 text-emerald-800",
  alerta: "border-amber-200 bg-amber-50 text-amber-800",
  ruim: "border-rose-200 bg-rose-50 text-rose-700",
  neutro: "border-sky-200 bg-sky-50 text-sky-800",
};

export default function DataAcertoPagamento({
  clienteId,
  nome,
  treatment,
  displayName,
  whatsapp,
  deve,
  promessa,
  faltaSql,
  hoje,
}: {
  clienteId: string;
  nome: string;
  treatment: string | null;
  displayName: string | null;
  whatsapp: string | null;
  deve: number;
  promessa: (PromessaPagamento & { pagoDesde: number }) | null;
  faltaSql: boolean;
  hoje: string;
}) {
  const router = useRouter();
  const somenteLeitura = useSomenteLeitura();
  const [editando, setEditando] = useState(false);
  const [data, setData] = useState(promessa && promessa.data >= hoje ? promessa.data : somarDias(hoje, 7));
  const [parte, setParte] = useState(promessa?.valor != null);
  const [valor, setValor] = useState(promessa?.valor != null ? String(promessa.valor).replace(".", ",") : "");
  const [obs, setObs] = useState(promessa?.observacao ?? "");
  const [salvando, setSalvando] = useState(false);

  const situacao = promessa ? situacaoPromessa(promessa, promessa.pagoDesde, deve, hoje) : null;
  const selo = promessa && situacao ? rotuloPromessa(promessa, situacao) : null;
  const lembrete =
    promessa && situacao && situacao.tipo !== "cumprida"
      ? buildWhatsAppLink(whatsapp, mensagemLembretePromessa(saudacaoCurta({ name: nome, treatment, displayName }), promessa, hoje))
      : null;

  async function salvar() {
    let v: number | null = null;
    if (parte) {
      v = lerValorPromessa(valor);
      if (v == null) return avisar("Digite quanto ela vai pagar.", "erro");
      if (v > deve + 0.005) return avisar(`O valor passa do que ela deve (${formatCurrency(deve)}).`, "erro");
      if (Math.abs(v - deve) < 0.005) v = null;
    }
    if (!data || data < hoje) return avisar("Escolha uma data de hoje em diante.", "erro");
    setSalvando(true);
    const { error } = await createClient().rpc("definir_promessa_pagamento", {
      p_client_id: clienteId,
      p_data: data,
      p_valor: v,
      p_observacao: obs.trim() || null,
    });
    setSalvando(false);
    if (error) {
      const falta = /definir_promessa_pagamento/.test(error.message) && /(not find|does not exist|schema cache)/i.test(error.message);
      return avisar(falta ? "Falta rodar o SQL da data de acerto." : error.message, "erro");
    }
    setEditando(false);
    avisar("Data de acerto anotada. No dia aparece a tarefa para conferir.");
    router.refresh();
  }

  async function tirar() {
    const ok = await confirmar({ titulo: "Tirar a data de acerto?", texto: "A tarefa do dia sai junto.", confirmar: "Tirar", perigo: true });
    if (!ok) return;
    const { error } = await createClient().rpc("excluir_promessa_pagamento", { p_client_id: clienteId });
    if (error) return avisar(error.message, "erro");
    setEditando(false);
    router.refresh();
  }

  return (
    <div className="space-y-2">
      {selo && (
        <div className={`flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${TOM[selo.tom]}`}>
          <CalendarClock size={14} className="mt-0.5 flex-shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{selo.texto}</p>
            {promessa?.observacao && <p className="opacity-80">{promessa.observacao}</p>}
          </div>
        </div>
      )}

      {!somenteLeitura && !editando && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => (faltaSql ? avisar("Falta rodar o SQL da data de acerto.", "erro") : setEditando(true))}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-neutral-300 py-1.5 text-xs font-medium text-neutral-700"
          >
            <CalendarClock size={14} /> {promessa ? "Trocar data de acerto" : "Anotar data de acerto"}
          </button>
          {lembrete && (
            <a
              href={lembrete}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-brand-teal py-1.5 text-xs font-medium text-brand-teal"
            >
              <MessageCircle size={14} /> Lembrar do combinado
            </a>
          )}
        </div>
      )}

      {editando && (
        <div className="space-y-2 rounded-xl border border-neutral-200 bg-white p-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold text-neutral-900">Quando ela disse que vai pagar?</p>
            <button type="button" onClick={() => setEditando(false)} aria-label="Fechar" className="text-neutral-400">
              <X size={16} />
            </button>
          </div>
          <input
            type="date"
            value={data}
            min={hoje}
            onChange={(e) => setData(e.target.value)}
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
          />
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setParte(false)}
              className={`rounded-lg border py-2 text-xs font-semibold ${!parte ? "border-brand-teal bg-brand-teal/10 text-brand-teal-dark" : "border-neutral-300 text-neutral-600"}`}
            >
              Tudo ({formatCurrency(deve)})
            </button>
            <button
              type="button"
              onClick={() => setParte(true)}
              className={`rounded-lg border py-2 text-xs font-semibold ${parte ? "border-brand-teal bg-brand-teal/10 text-brand-teal-dark" : "border-neutral-300 text-neutral-600"}`}
            >
              Uma parte
            </button>
          </div>
          {parte && (
            <input
              inputMode="decimal"
              value={valor}
              onChange={(e) => setValor(e.target.value)}
              placeholder="Quanto, em R$ (ex.: 500)"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            />
          )}
          <input
            value={obs}
            onChange={(e) => setObs(e.target.value)}
            maxLength={300}
            placeholder="Observação (opcional)"
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={salvar}
              disabled={salvando}
              className="flex-1 rounded-lg bg-neutral-900 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {salvando ? "Salvando..." : "Salvar"}
            </button>
            {promessa && (
              <button type="button" onClick={tirar} className="rounded-lg border border-rose-200 px-3 py-2 text-sm font-medium text-rose-600">
                Tirar
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
