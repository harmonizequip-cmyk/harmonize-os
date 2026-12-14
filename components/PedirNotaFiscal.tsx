"use client";

// "Pedir nota fiscal" (03/12/2026, pedido do dono): na locação da ficha da cliente,
// abre a prévia com os dados da cliente e o valor da locação e manda pelo WhatsApp
// do financeiro (Configurações > Empresa). Sem número salvo, abre o WhatsApp para
// escolher o contato. Na ficha, mandar registra a nota como pedida (aoMandar,
// controle de notas fiscais). Texto em lib/nota-fiscal.ts.

import { useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { AlertTriangle, Check, Copy, Receipt, Send, X } from "lucide-react";
import { buildWhatsAppLink } from "@/lib/format";
import { usePreferencias } from "@/lib/usar-preferencias";
import { faltandoParaNota, mensagemNotaFiscal, type ClienteNota, type LocacaoNota } from "@/lib/nota-fiscal";

export default function PedirNotaFiscal({
  cliente,
  locacao,
  compacto = false,
  aoMandar,
}: {
  cliente: ClienteNota;
  locacao: LocacaoNota;
  compacto?: boolean;
  /** Chamado ao mandar ao financeiro (o controle de notas registra a nota como pedida). */
  aoMandar?: () => void;
}) {
  const prefs = usePreferencias();
  const [aberto, setAberto] = useState(false);
  const [copiado, setCopiado] = useState(false);
  const texto = mensagemNotaFiscal(cliente, locacao);
  const falta = faltandoParaNota(cliente);
  const numero = prefs.empresa.whatsappFinanceiro;

  function enviar() {
    const link = numero ? buildWhatsAppLink(numero, texto) : `https://wa.me/?text=${encodeURIComponent(texto)}`;
    if (link) window.open(link, "_blank");
    aoMandar?.();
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
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setAberto(true);
        }}
        className={
          compacto
            ? "flex items-center gap-1.5 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-medium text-neutral-600 hover:border-brand-teal hover:text-brand-teal"
            : "mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-neutral-200 py-1.5 text-xs font-medium text-neutral-600 hover:border-brand-teal hover:text-brand-teal"
        }
      >
        <Receipt size={13} strokeWidth={1.75} />
        Pedir nota fiscal
      </button>
      {aberto &&
        createPortal(
          <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setAberto(false)}>
            <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <p className="flex items-center gap-2 text-base font-bold text-neutral-900">
                  <Receipt size={18} className="text-brand-teal-dark" /> Pedir nota fiscal
                </p>
                <button onClick={() => setAberto(false)} aria-label="Fechar" className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100">
                  <X size={18} />
                </button>
              </div>
              {falta.length > 0 && (
                <p className="mt-3 flex items-start gap-1.5 rounded-2xl bg-amber-50 p-3 text-[12.5px] text-amber-800">
                  <AlertTriangle size={15} className="mt-0.5 flex-shrink-0" />
                  Falta no cadastro: {falta.join(", ")}. Complete em &quot;Editar&quot; na ficha antes de mandar, ou mande assim e o financeiro pede.
                </p>
              )}
              <pre className="mt-3 whitespace-pre-wrap rounded-2xl bg-neutral-50 p-3 font-sans text-[13px] leading-relaxed text-neutral-800">{texto}</pre>
              <div className="mt-3 flex gap-2">
                <button onClick={enviar} className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 text-sm font-semibold text-white">
                  <Send size={16} /> {numero ? "Mandar ao financeiro" : "Escolher contato no WhatsApp"}
                </button>
                <button onClick={copiar} className="flex min-h-12 items-center justify-center gap-1.5 rounded-2xl border border-neutral-200 px-4 text-sm text-neutral-700">
                  {copiado ? <Check size={16} className="text-emerald-600" /> : <Copy size={16} />} {copiado ? "Copiado" : "Copiar"}
                </button>
              </div>
              {!numero && (
                <p className="mt-2 text-[11.5px] text-neutral-500">
                  Salve o WhatsApp do financeiro em{" "}
                  <Link href="/configuracoes?secao=empresa" className="font-medium text-brand-teal-dark underline">
                    Configurações &gt; Empresa
                  </Link>{" "}
                  para abrir direto na conversa dele.
                </p>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
