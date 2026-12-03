"use client";

// "Prorrogar" de um voucher de indicação (03/12/2026, pedido do dono): o prazo
// continua 90 dias, e o dono estende à mão quando precisa (ex.: cliente com
// vários vouchers guardados). Voucher vencido volta a valer a partir de hoje.
// Grava por prorrogar_desconto_indicacao (só administrador).

import { useState } from "react";
import { CalendarPlus, Loader2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { avisar, pedirTexto } from "@/components/Dialogos";
import { useSomenteLeitura } from "@/components/SomenteLeitura";
import { formatDate } from "@/lib/format";
import { lerDiasProrrogar } from "@/lib/indicacao";

export default function ProrrogarVoucher({ descontoId, vencido, onPronto }: { descontoId: string; vencido?: boolean; onPronto?: () => void }) {
  const somenteLeitura = useSomenteLeitura();
  const [ocupado, setOcupado] = useState(false);
  if (somenteLeitura) return null;

  async function prorrogar() {
    const txt = await pedirTexto({
      titulo: "Prorrogar o voucher",
      texto: vencido ? "Ele volta a valer, contando a partir de hoje. Por quantos dias?" : "Quantos dias a mais ele vai valer?",
      valorInicial: "30",
      placeholder: "Dias",
      confirmar: "Prorrogar",
    });
    if (txt === null) return;
    const dias = lerDiasProrrogar(txt);
    if (!dias) return avisar("Digite de 1 a 365 dias.", "erro");
    setOcupado(true);
    const { data, error } = await createClient().rpc("prorrogar_desconto_indicacao", { p_desconto_id: descontoId, p_dias: dias });
    setOcupado(false);
    if (error) {
      const falta = /prorrogar_desconto_indicacao|function/i.test(error.message);
      return avisar(falta ? "Falta rodar o SQL do prorrogar voucher." : error.message, "erro");
    }
    avisar(`Prorrogado: vale até ${formatDate(data as string)}.`);
    onPronto?.();
  }

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        prorrogar();
      }}
      disabled={ocupado}
      className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-neutral-700 ring-1 ring-neutral-200 disabled:opacity-60"
    >
      {ocupado ? <Loader2 size={12} className="animate-spin" /> : <CalendarPlus size={12} />} Prorrogar
    </button>
  );
}
