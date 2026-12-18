import { createClient } from "@/lib/supabase/server";
import { hojeLocal } from "@/lib/period";
import { carregarAcompanhamento } from "@/lib/carregar-acompanhamento";
import AcompanhamentoClient from "./AcompanhamentoClient";

// Acompanhar clientes novas (18/12/2026, pedido do dono): mensagem de 30, 60
// e 90 dias depois da primeira locação. Regras em lib/acompanhamento-novas.ts.
export const dynamic = "force-dynamic";

export default async function AcompanhamentoPage() {
  const supabase = createClient();
  const hoje = hojeLocal();
  let erro: string | null = null;
  let itens: Awaited<ReturnType<typeof carregarAcompanhamento>> = [];
  try {
    itens = await carregarAcompanhamento(supabase, hoje);
  } catch (e) {
    erro = e instanceof Error ? e.message : String(e);
  }
  return <AcompanhamentoClient itens={itens} hoje={hoje} erro={erro} />;
}
