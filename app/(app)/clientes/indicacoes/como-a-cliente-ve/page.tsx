import Link from "next/link";
import { ArrowLeft, Eye } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { hojeLocal } from "@/lib/period";
import MinhasIndicacoes from "@/components/MinhasIndicacoes";
import type { ResumoIndicacoes } from "@/lib/indicacao";

// Prévia de "Minhas indicações" para o dono (Recursos em teste e ficha da
// cliente): a mesma tela do portal, com os dados da cliente escolhida.
export default async function ComoAClienteVePage(props: { searchParams: Promise<{ cliente?: string }> }) {
  const { cliente } = await props.searchParams;
  const supabase = createClient();
  // Quem indicou alguém, quem tem mais indicações primeiro.
  const { data: indicadas } = await supabase.from("clients").select("indicado_por").not("indicado_por", "is", null).eq("is_test", false);
  const conta = new Map<string, number>();
  for (const r of indicadas ?? []) conta.set(r.indicado_por as string, (conta.get(r.indicado_por as string) ?? 0) + 1);
  const ids = Array.from(conta.entries()).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id]) => id);
  const { data: nomes } = ids.length ? await supabase.from("clients").select("id, name, display_name, treatment").in("id", ids) : { data: [] };
  const porId = new Map((nomes ?? []).map((n) => [n.id as string, [n.treatment, n.display_name || n.name].filter(Boolean).join(" ")]));
  const escolhida = cliente && /^[0-9a-f-]{36}$/i.test(cliente) ? cliente : ids[0] ?? null;
  const { data, error } = escolhida ? await supabase.rpc("indicacoes_da_cliente", { p_client_id: escolhida }) : { data: null, error: null };
  const nome = escolhida ? porId.get(escolhida) ?? "a cliente" : null;

  return (
    <div className="mx-auto max-w-xl space-y-3 p-4">
      <Link href="/configuracoes?secao=recursos" className="inline-flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-800">
        <ArrowLeft size={15} /> Recursos em teste
      </Link>
      <div className="flex items-start gap-2 rounded-2xl border border-violet-200 bg-violet-50 p-3 text-sm text-violet-800">
        <Eye size={16} className="mt-0.5 flex-shrink-0" />
        <span>Prévia: é assim que {nome ?? "a cliente"} vê as indicações no portal. Os botões funcionam, mas o link é o dela.</span>
      </div>
      {ids.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {ids.map((id) => (
            <Link
              key={id}
              href={`/clientes/indicacoes/como-a-cliente-ve?cliente=${id}`}
              className={`rounded-full px-3 py-1 text-xs ${id === escolhida ? "bg-neutral-900 text-white" : "border border-neutral-200 bg-white text-neutral-700"}`}
            >
              {porId.get(id) ?? "Cliente"} ({conta.get(id)})
            </Link>
          ))}
        </div>
      )}
      {!escolhida ? (
        <p className="rounded-2xl border border-neutral-200 bg-white p-4 text-sm text-neutral-600">Nenhuma cliente indicou alguém ainda.</p>
      ) : error && /indicacoes_da_cliente|function/i.test(error.message) ? (
        <p className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">Falta rodar o SQL das indicações no portal.</p>
      ) : (
        <MinhasIndicacoes dados={(data as ResumoIndicacoes | null) ?? null} erro={error ? "Não consegui carregar as indicações." : null} hoje={hojeLocal()} nome={nome} />
      )}
    </div>
  );
}
