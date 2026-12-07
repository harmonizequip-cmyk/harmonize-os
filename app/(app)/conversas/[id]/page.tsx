import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { carregarConversa } from "@/lib/carregar-conversas";
import { hojeLocal } from "@/lib/period";
import { FaltaSqlConversas } from "../comum";
import ConversaClient from "./ConversaClient";

// Uma conversa do WhatsApp: mensagens por dia, mídia por link assinado e
// campo para responder dentro da janela de 24 h.
export const dynamic = "force-dynamic";

export default async function ConversaPage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = createClient();
  const r = await carregarConversa(supabase, id);
  if (r.faltaSql) {
    return (
      <div className="space-y-4">
        <Link href="/conversas" className="inline-flex items-center gap-1 text-sm font-medium text-neutral-500">
          <ChevronLeft size={16} /> Conversas
        </Link>
        <FaltaSqlConversas />
      </div>
    );
  }
  if (!r.conversa) notFound();
  return (
    <ConversaClient
      conversaInicial={r.conversa}
      cliente={r.cliente}
      mensagensIniciais={r.mensagens}
      temMaisInicial={r.temMais}
      hoje={hojeLocal()}
      acoesIaIniciais={r.acoesIa}
      temIa={r.temIa}
    />
  );
}
