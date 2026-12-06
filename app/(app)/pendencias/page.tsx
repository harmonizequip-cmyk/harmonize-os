import { createClient } from "@/lib/supabase/server";
import { hojeLocal } from "@/lib/period";
import { fetchSettings } from "@/lib/settings";
import { buscarPendencias, buscarTaxasAReceber, buscarReservasSemDisparos } from "@/lib/pendencias";
import { carregarPromessas } from "@/lib/promessa-pagamento";
import PendenciasClient from "./PendenciasClient";

// Controle de pendências de pagamento: quem está devendo, quanto e há
// quantos dias. O cálculo vive em lib/pendencias.ts e é o mesmo do total
// do Dashboard. Também lista as taxas de reserva vencidas, que o aviso
// vermelho do Dashboard aponta para cá.
export default async function PendenciasPage() {
  const supabase = createClient();
  const hoje = hojeLocal();
  const { diasCobrancaTaxa } = await fetchSettings(supabase);
  const [pendencias, taxas, semDisparos] = await Promise.all([
    buscarPendencias(supabase, hoje),
    buscarTaxasAReceber(supabase, hoje, diasCobrancaTaxa),
    buscarReservasSemDisparos(supabase, hoje),
  ]);
  // Data de acerto de quem está devendo (sem o SQL, a tela segue sem ela).
  const { promessas, faltaSql, erro } = await carregarPromessas(supabase, pendencias.clientes.map((c) => c.clientId));
  return (
    <PendenciasClient
      pendencias={pendencias}
      taxas={taxas}
      semDisparos={semDisparos}
      diasCobrancaTaxa={diasCobrancaTaxa}
      promessas={Object.fromEntries(promessas)}
      faltaSqlPromessa={faltaSql}
      erroPromessa={erro}
      hoje={hoje}
    />
  );
}
