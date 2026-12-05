import { createClient } from "@/lib/supabase/server";
import { carregarConferirExtrato } from "@/lib/carregar-conferir-extrato";
import ConferirExtrato from "@/components/ConferirExtrato";

// Conferir extrato da conta da Harmonize (04/12/2026): importa o OFX do banco e
// compara com os lançamentos. A do Pessoal fica em /pessoal/conferir.
export default async function ConferirExtratoPage() {
  const dados = await carregarConferirExtrato(createClient(), "harmonize");
  return <ConferirExtrato dados={dados} />;
}
