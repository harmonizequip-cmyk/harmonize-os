import { createClient } from "@/lib/supabase/server";
import { carregarConferirExtrato } from "@/lib/carregar-conferir-extrato";
import ConferirExtrato from "@/components/ConferirExtrato";

// Conferir extrato da conta pessoal (04/12/2026): mesma tela da Harmonize.
export default async function ConferirExtratoPessoalPage() {
  const dados = await carregarConferirExtrato(createClient(), "pessoal");
  return <ConferirExtrato dados={dados} />;
}
