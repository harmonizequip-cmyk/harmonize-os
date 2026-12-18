"use client";

// Nota fiscal de uma locação na ficha da cliente (14/12/2026, pedido do dono):
// mostra a situação (sem nota, pedida, emitida, mandada, não precisa), o
// "Pedir nota fiscal" ao financeiro (que já registra a nota como pedida) e
// "Já emitida" (um toque, anexo opcional, components/NotaJaEmitida.tsx) e
// "Registrar nota"/"Abrir nota", que abre a janela com número, data, valor e
// os anexos (PDF e XML). Regras em lib/notas-fiscais.ts.

import { useState } from "react";
import { FileCheck2, Paperclip, Receipt } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import PedirNotaFiscal from "@/components/PedirNotaFiscal";
import NotaFiscalModal, { type ClienteDaNota } from "@/components/NotaFiscalModal";
import NotaJaEmitida from "@/components/NotaJaEmitida";
import { periodoDaLocacao, type ClienteNota, type LocacaoNota } from "@/lib/nota-fiscal";
import { notaDaLocacao, pedidaAtrasada, ROTULO_SITUACAO, situacaoDaNota, type NotaFiscal, type SituacaoNota } from "@/lib/notas-fiscais";
import { hojeLocal } from "@/lib/period";

const COR: Record<SituacaoNota, string> = {
  sem_nota: "bg-neutral-100 text-neutral-600",
  pedida: "bg-amber-50 text-amber-700",
  emitida: "bg-sky-50 text-sky-700",
  enviada: "bg-emerald-50 text-emerald-700",
  dispensada: "bg-neutral-100 text-neutral-500",
};

export function SeloNota({ situacao, atrasada }: { situacao: SituacaoNota; atrasada?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${atrasada ? "bg-red-50 text-red-700" : COR[situacao]}`}>
      <Receipt size={11} /> {situacao === "sem_nota" ? "Sem nota" : `NF ${ROTULO_SITUACAO[situacao].toLowerCase()}`}
      {atrasada ? " há dias" : ""}
    </span>
  );
}

export default function NotaFiscalLocacao({
  cliente,
  locacao,
  notas,
  faltaSql,
  onMudou,
  compacto = false,
}: {
  cliente: ClienteNota & ClienteDaNota;
  locacao: LocacaoNota & { id: string };
  notas: NotaFiscal[];
  faltaSql: boolean;
  onMudou: () => void;
  compacto?: boolean;
}) {
  const [aberta, setAberta] = useState(false);
  const nota = notaDaLocacao(notas);
  const situacao = situacaoDaNota(nota);
  const atrasada = !!nota && pedidaAtrasada(nota, hojeLocal());

  // Mandou o pedido ao financeiro e ainda não há nota: registra como pedida.
  async function aoPedir() {
    if (faltaSql || nota) return;
    const { error } = await createClient().rpc("salvar_nota_fiscal", {
      p_id: null,
      p_client_id: cliente.id,
      p_rental_id: locacao.id,
      p_status: "pedida",
      p_valor: locacao.calculated_value > 0 ? locacao.calculated_value : null,
    });
    if (!error) onMudou();
  }

  const botao = compacto
    ? "flex items-center gap-1.5 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-medium text-neutral-600 hover:border-brand-teal hover:text-brand-teal"
    : "flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-neutral-200 py-1.5 text-xs font-medium text-neutral-600 hover:border-brand-teal hover:text-brand-teal";

  return (
    <div className={compacto ? "flex flex-wrap items-center gap-1.5" : "mt-2 space-y-1.5"} onClick={(e) => e.stopPropagation()}>
      {!faltaSql && (situacao !== "sem_nota" || !compacto) && (
        <div className="flex flex-wrap items-center gap-1.5">
          <SeloNota situacao={situacao} atrasada={atrasada} />
          {nota?.numero && <span className="text-[11px] text-neutral-500">nº {nota.numero}</span>}
          {nota?.arquivo_path && <Paperclip size={12} className="text-neutral-400" aria-label="Com anexo" />}
        </div>
      )}
      <div className={compacto ? "flex gap-1.5" : "flex gap-2"}>
        {(situacao === "sem_nota" || situacao === "pedida") && (
          <div className={compacto ? "" : "flex-1 [&>button]:mt-0"}>
            <PedirNotaFiscal compacto={compacto} cliente={cliente} locacao={locacao} aoMandar={aoPedir} />
          </div>
        )}
        {!faltaSql && (situacao === "sem_nota" || situacao === "pedida") && (
          <NotaJaEmitida
            clienteId={cliente.id}
            rentalId={locacao.id}
            nota={nota}
            valorLocacao={locacao.calculated_value}
            className={botao}
            onMudou={onMudou}
          />
        )}
        {!faltaSql && (
          <button type="button" onClick={() => setAberta(true)} className={botao}>
            <FileCheck2 size={13} strokeWidth={1.75} /> {nota ? "Abrir nota" : "Registrar nota"}
          </button>
        )}
      </div>
      {aberta && (
        <NotaFiscalModal
          nota={nota}
          cliente={cliente}
          rentalId={locacao.id}
          valorPadrao={locacao.calculated_value > 0 ? locacao.calculated_value : null}
          periodo={periodoDaLocacao(locacao)}
          onClose={() => setAberta(false)}
          onMudou={onMudou}
        />
      )}
    </div>
  );
}
