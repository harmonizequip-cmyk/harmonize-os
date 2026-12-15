import { createClient } from "@/lib/supabase/server";
import { buscarTodas } from "@/lib/buscar-todas";
import { lerJanela } from "@/lib/origens-clientes";
import OrigensClient, { type PessoaOrigem } from "./OrigensClient";

// De onde vêm os clientes (pedido do dono, 15/12/2026): contatos, quem alugou,
// conversão e faturamento por origem do cadastro. Regras em lib/origens-clientes.ts.
export const dynamic = "force-dynamic";

export default async function OrigensPage(props: { searchParams: Promise<{ janela?: string }> }) {
  const { janela } = await props.searchParams;
  const supabase = createClient();
  try {
    const [clientes, locacoes] = await Promise.all([
      buscarTodas<any>((de, ate) =>
        supabase
          .from("clients")
          .select("id, name, display_name, origem, created_at, stage")
          .eq("is_test", false)
          .order("id")
          .range(de, ate)
      ),
      buscarTodas<any>((de, ate) =>
        supabase.from("rentals_contabilizaveis").select("id, client_id, calculated_value").order("id").range(de, ate)
      ),
    ]);
    const pessoas: PessoaOrigem[] = clientes
      .filter((c) => c.stage !== "desqualificado" || (c.origem ?? "").trim())
      .map((c) => ({ id: c.id, nome: c.display_name || c.name, nomeCompleto: c.name, origem: c.origem ?? null, criadoEm: c.created_at ?? null }));
    const loc = locacoes.map((l) => ({ clientId: l.client_id ?? null, valor: Number(l.calculated_value) || 0 }));
    return <OrigensClient pessoas={pessoas} locacoes={loc} janela={lerJanela(janela)} erro={null} />;
  } catch (e) {
    return <OrigensClient pessoas={[]} locacoes={[]} janela={lerJanela(janela)} erro={(e as Error).message} />;
  }
}
