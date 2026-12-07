import Link from "next/link";
import { ChevronLeft, Sparkles } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { acoesRecentes, ehFaltaDaIa } from "@/lib/carregar-conversas";
import { ehFaltaDeTabelaWa } from "@/lib/whatsapp";
import { hojeLocal } from "@/lib/period";
import { IconeChip } from "@/components/ui/Visual";
import { FaltaSqlConversas } from "../comum";
import AcoesIaClient from "./AcoesIaClient";

// "O que a IA fez" (etapa 2 das Conversas do WhatsApp): tudo que a IA aplicou
// ou sugeriu nos últimos 7 dias, por dia, com filtro por tipo, Desfazer,
// Confirmar e Descartar. ?filtro=sugestoes abre só as sugestões (aviso do Dashboard).
export const dynamic = "force-dynamic";

export default async function AcoesIaPage(props: { searchParams: Promise<{ filtro?: string }> }) {
  const sp = await props.searchParams;
  const supabase = createClient();

  const voltar = (
    <Link href="/conversas" className="inline-flex items-center gap-1 text-sm font-medium text-neutral-500">
      <ChevronLeft size={16} /> Conversas
    </Link>
  );
  const cabecalho = (
    <section className="cartao p-5">
      <div className="flex items-start gap-3">
        <IconeChip icone={Sparkles} cor="verde" tamanho="lg" />
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-bold text-neutral-900">O que a IA fez</h1>
          <p className="mt-0.5 text-[13px] leading-snug text-neutral-500">
            O que a IA anotou, mudou ou sugeriu ao ler as conversas nos últimos 7 dias. Tudo pode ser desfeito; ela nunca manda mensagem.
          </p>
        </div>
      </div>
    </section>
  );

  const teste = await supabase.from("wa_ia_acoes").select("id").limit(1);
  if (teste.error) {
    const semConversas = ehFaltaDeTabelaWa(teste.error) && !/wa_ia_acoes/i.test(teste.error.message ?? "");
    if (semConversas) {
      return (
        <div className="space-y-4">
          {voltar}
          <FaltaSqlConversas />
        </div>
      );
    }
    if (ehFaltaDaIa(teste.error) || ehFaltaDeTabelaWa(teste.error)) {
      return (
        <div className="space-y-4">
          {voltar}
          {cabecalho}
          <section className="cartao p-5">
            <p className="text-base font-bold text-neutral-900">Falta rodar o SQL da IA das conversas</p>
            <p className="mt-1 text-sm text-neutral-600">Assim que o SQL da etapa 2 for rodado no Supabase, esta tela passa a mostrar o que a IA fez.</p>
          </section>
        </div>
      );
    }
    throw new Error(`Não consegui carregar o que a IA fez: ${teste.error.message}`);
  }

  const acoes = await acoesRecentes(supabase, 7);
  const idsClientes = [...new Set(acoes.map((a) => a.client_id).filter((x): x is string => !!x))];
  const idsConversas = [...new Set(acoes.map((a) => a.conversa_id))];
  const nomes: Record<string, string> = {};
  for (let i = 0; i < idsClientes.length; i += 200) {
    const { data, error } = await supabase.from("clients").select("id, name, display_name").in("id", idsClientes.slice(i, i + 200));
    if (error) throw new Error(`Não consegui carregar as clientes: ${error.message}`);
    for (const c of (data ?? []) as { id: string; name: string; display_name: string | null }[]) nomes[c.id] = c.display_name || c.name;
  }
  const nomesConversa: Record<string, string> = {};
  for (let i = 0; i < idsConversas.length; i += 200) {
    const { data, error } = await supabase.from("wa_conversas").select("id, nome_perfil, contato").in("id", idsConversas.slice(i, i + 200));
    if (error) throw new Error(`Não consegui carregar as conversas: ${error.message}`);
    for (const c of (data ?? []) as { id: string; nome_perfil: string | null; contato: string }[]) nomesConversa[c.id] = c.nome_perfil || c.contato;
  }

  return (
    <div className="space-y-4">
      {voltar}
      {cabecalho}
      <AcoesIaClient acoes={acoes} nomes={nomes} nomesConversa={nomesConversa} hoje={hojeLocal()} filtroInicial={sp.filtro} />
    </div>
  );
}
