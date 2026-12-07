import { createClient } from "@/lib/supabase/server";
import { hojeLocal } from "@/lib/period";
import { carregarSaudeClientes, type SaudeComCliente } from "@/lib/carregar-saude-clientes";
import { carregarRankingClientes, type ClienteRankingComDados } from "@/lib/carregar-ranking-clientes";
import InsightsClient from "./InsightsClient";

// Cérebro: insights da IA (com fila de ação e resultado em 30 dias) e a saúde do
// consultório das clientes (sinais calculados sem IA, lib/saude-clientes.ts).
export const dynamic = "force-dynamic";

export default async function InsightsPage() {
  const supabase = createClient();
  const hoje = hojeLocal();
  let saude: SaudeComCliente[] = [];
  let saudeErro: string | null = null;
  try {
    saude = await carregarSaudeClientes(supabase, hoje);
  } catch (e) {
    saudeErro = e instanceof Error ? e.message : "Não consegui ler a saúde das clientes.";
  }
  let ranking: ClienteRankingComDados[] = [];
  let rankingErro: string | null = null;
  try {
    ranking = await carregarRankingClientes(supabase, hoje);
  } catch (e) {
    rankingErro = e instanceof Error ? e.message : "Não consegui montar o ranking das clientes.";
  }
  return <InsightsClient hoje={hoje} saude={saude} saudeErro={saudeErro} ranking={ranking} rankingErro={rankingErro} />;
}
