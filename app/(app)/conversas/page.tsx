import { redirect } from "next/navigation";
import Link from "next/link";
import { MessagesSquare, Sparkles } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { carregarConversas, conversaDaCliente } from "@/lib/carregar-conversas";
import { linkConversa } from "@/lib/atalhos";
import { hojeLocal } from "@/lib/period";
import { IconeChip } from "@/components/ui/Visual";
import ConversasClient from "./ConversasClient";
import { FaltaSqlConversas } from "./comum";

// Conversas do WhatsApp da Harmonize (Telnyx, coexistência), etapas 1 e 2 (IA).
// /conversas?cliente=<id> abre a conversa da cliente, se houver.
export const dynamic = "force-dynamic";

export default async function ConversasPage(props: { searchParams: Promise<{ cliente?: string; filtro?: string }> }) {
  const sp = await props.searchParams;
  const supabase = createClient();
  const r = await carregarConversas(supabase);

  let semConversaCom: string | null = null;
  if (!r.faltaSql && sp.cliente && /^[0-9a-f-]{36}$/i.test(sp.cliente)) {
    const id = await conversaDaCliente(supabase, sp.cliente);
    if (id) redirect(linkConversa(id));
    const { data } = await supabase.from("clients").select("name, display_name").eq("id", sp.cliente).maybeSingle();
    const c = data as { name: string; display_name: string | null } | null;
    semConversaCom = c ? c.display_name || c.name : "esta cliente";
  }

  const cabecalho = (
    <section className="cartao relative overflow-hidden p-5">
      <div className="flex items-start gap-3">
        <IconeChip icone={MessagesSquare} cor="verde" tamanho="lg" />
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-bold text-neutral-900">Conversas</h1>
          <p className="mt-0.5 text-[13px] leading-snug text-neutral-500">
            O WhatsApp da Harmonize dentro do app. O que você manda pelo celular também aparece aqui.
          </p>
        </div>
      </div>
      {!r.faltaSql && r.temIa && (
        <Link
          href="/conversas/ia"
          className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700 ring-1 ring-emerald-100"
        >
          <Sparkles size={14} /> O que a IA fez
        </Link>
      )}
    </section>
  );

  if (r.faltaSql) {
    return (
      <div className="space-y-4">
        {cabecalho}
        <FaltaSqlConversas />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {cabecalho}
      <ConversasClient
        conversas={r.conversas}
        clientes={r.clientes}
        hoje={hojeLocal()}
        filtroInicial={sp.filtro}
        semConversaCom={semConversaCom}
        acoesIa={r.acoesIa}
        temIa={r.temIa}
      />
    </div>
  );
}
