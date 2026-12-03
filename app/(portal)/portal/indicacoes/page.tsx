import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { hojeLocal } from "@/lib/period";
import { carregarRecursosLiberados } from "@/lib/carregar-recursos";
import { estaLiberado } from "@/lib/recursos";
import MinhasIndicacoes from "@/components/MinhasIndicacoes";
import type { ResumoIndicacoes } from "@/lib/indicacao";
import { clienteDoPortal } from "../carregar";

// "Minhas indicações" no portal (03/12/2026): só com o recurso liberado em
// Configurações > Recursos em teste. minhas_indicacoes() devolve só as dela.
export default async function IndicacoesPortalPage() {
  const supabase = createClient();
  if (!estaLiberado(await carregarRecursosLiberados(supabase), "indicacoes-portal")) redirect("/portal");
  const [{ data, error }, cli] = await Promise.all([supabase.rpc("minhas_indicacoes"), clienteDoPortal(supabase)]);
  return (
    <div className="space-y-3">
      <Link href="/portal" className="inline-flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-800">
        <ArrowLeft size={15} /> Meus pacientes
      </Link>
      <MinhasIndicacoes dados={(data as ResumoIndicacoes | null) ?? null} erro={error ? "Não consegui carregar suas indicações. Tente de novo." : null} hoje={hojeLocal()} nome={cli?.profissional ?? null} />
    </div>
  );
}
