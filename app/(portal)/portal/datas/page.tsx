import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { hojeLocal } from "@/lib/period";
import { carregarRecursosLiberados } from "@/lib/carregar-recursos";
import { estaLiberado } from "@/lib/recursos";
import PedirDatas from "@/components/PedirDatas";
import { lerMinhasReservas, type PedidoData } from "@/lib/pedidos-data";
import MinhasReservas from "@/components/MinhasReservas";

// "Minhas reservas" e "Quero alugar" no portal (05/12/2026): só com o recurso liberado em
// Configurações > Recursos em teste. A política pedidos_data_select só devolve os dela.
export default async function PedirDatasPortalPage() {
  const supabase = createClient();
  if (!estaLiberado(await carregarRecursosLiberados(supabase), "datas-portal")) redirect("/portal");
  const [{ data, error }, res] = await Promise.all([
    supabase
      .from("pedidos_data")
      .select("id, client_id, datas, observacao, status, resposta, created_at, respondido_em")
      .order("created_at", { ascending: false })
      .limit(30),
    supabase.rpc("minhas_reservas"),
  ]);
  const { data: zap } = await supabase.rpc("contato_harmonize");
  return (
    <div className="mx-auto max-w-xl space-y-3">
      <Link href="/portal" className="inline-flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-800">
        <ArrowLeft size={15} /> Meus pacientes
      </Link>
      <MinhasReservas whatsappHarmonize={typeof zap === "string" ? zap : null} reservas={lerMinhasReservas(res.data)} erro={res.error ? "Não consegui carregar suas reservas. Tente de novo." : null} />
      <PedirDatas hoje={hojeLocal()} pedidos={(data as PedidoData[] | null) ?? []} erro={error ? "Não consegui carregar seus pedidos. Tente de novo." : null} />
    </div>
  );
}
