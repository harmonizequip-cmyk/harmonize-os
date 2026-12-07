"use client";

// Ficha da cliente: atalho para a conversa dela no WhatsApp da Harmonize
// dentro do app (Conversas do WhatsApp, etapa 1, 07/12/2026). Só aparece
// quando há conversa ligada a ela; sem o SQL das conversas, não aparece.

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight, MessagesSquare } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { linkConversa } from "@/lib/atalhos";
import { horaNaLista, type ConversaWa } from "@/lib/whatsapp";
import { hojeLocal } from "@/lib/period";
import { IconeChip } from "@/components/ui/Visual";

type Linha = Pick<ConversaWa, "id" | "ultima_mensagem" | "ultima_em" | "ultima_direcao" | "nao_lidas">;

export default function ConversaWhatsappFicha({ clienteId }: { clienteId: string }) {
  const [conversa, setConversa] = useState<Linha | null>(null);

  useEffect(() => {
    let vivo = true;
    createClient()
      .from("wa_conversas")
      .select("id, ultima_mensagem, ultima_em, ultima_direcao, nao_lidas")
      .eq("client_id", clienteId)
      .order("ultima_em", { ascending: false, nullsFirst: false })
      .limit(1)
      .then(({ data, error }) => {
        if (vivo && !error) setConversa(((data ?? [])[0] as Linha | undefined) ?? null);
      });
    return () => {
      vivo = false;
    };
  }, [clienteId]);

  if (!conversa) return null;
  return (
    <Link href={linkConversa(conversa.id)} className="cartao flex items-center gap-3 p-4 active:bg-neutral-50">
      <IconeChip icone={MessagesSquare} cor="verde" />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="flex-1 text-[15px] font-bold text-neutral-900">Conversa no WhatsApp</span>
          <span className="text-[11px] text-neutral-400">{horaNaLista(conversa.ultima_em, hojeLocal())}</span>
        </span>
        <span className="mt-0.5 block truncate text-[13px] text-neutral-500">
          {conversa.ultima_direcao === "saida" ? "Você: " : ""}
          {conversa.ultima_mensagem ?? "Sem mensagens"}
        </span>
      </span>
      {conversa.nao_lidas > 0 && (
        <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-600 px-1.5 text-[11px] font-bold text-white">{conversa.nao_lidas}</span>
      )}
      <ChevronRight size={18} className="text-neutral-300" />
    </Link>
  );
}
