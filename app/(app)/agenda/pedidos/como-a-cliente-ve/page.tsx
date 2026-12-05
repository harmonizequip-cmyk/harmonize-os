import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { hojeLocal, somarDias } from "@/lib/period";
import { createClient } from "@/lib/supabase/server";
import { fetchSettings } from "@/lib/settings";
import PedirDatas from "@/components/PedirDatas";
import type { MinhaReserva, PedidoData } from "@/lib/pedidos-data";
import MinhasReservas from "@/components/MinhasReservas";

// Prévia do "Quero alugar" do portal para o dono (Configurações > Recursos em teste).
// Nada é gravado (modo demo); os pedidos abaixo são de exemplo.
export default async function PreviaPedirDatasPage() {
  const hoje = hojeLocal();
  const agora = new Date().toISOString();
  const exemplo: PedidoData[] = [
    { id: "ex1", client_id: "", datas: [somarDias(hoje, 9), somarDias(hoje, 16)], observacao: "Prefiro de manhã", status: "aberto", resposta: null, created_at: agora, respondido_em: null },
    { id: "ex2", client_id: "", datas: [somarDias(hoje, 3)], observacao: null, status: "respondido", resposta: "disponivel", created_at: new Date(Date.now() - 5 * 86400000).toISOString(), respondido_em: agora },
  ];
  // Chave PIX padrão e taxa de verdade, para o dono testar o copia e cola no banco dele.
  const supabase = createClient();
  const [{ data: conta }, settings] = await Promise.all([
    supabase.from("contas_pix").select("chave, titular, tipo_chave").eq("ativa", true).order("padrao", { ascending: false }).order("ordem").limit(1).maybeSingle(),
    fetchSettings(supabase).catch(() => null),
  ]);
  const pix = conta ? { chave: conta.chave, titular: conta.titular, tipo: conta.tipo_chave, cidade: settings?.preferencias?.empresa?.cidadeForo ?? null } : null;
  const reservas: MinhaReserva[] = [
    { id: "r1", data: somarDias(hoje, 4), ate: null, hipro: "HIPRO 1", hora_inicio: "09:00", hora_fim: null, cidade: "RECIFE", situacao: "pre_reserva", taxa_valor: settings?.reservationFee || 250, pix, comprovante_em: null },
    { id: "r2", data: somarDias(hoje, 20), ate: null, hipro: "HIPRO 2", hora_inicio: null, hora_fim: null, cidade: "RECIFE", situacao: "reservado", taxa_valor: null },
  ];
  return (
    <div className="mx-auto max-w-xl space-y-3">
      <Link href="/configuracoes?secao=recursos" className="inline-flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-800">
        <ArrowLeft size={15} /> Recursos em teste
      </Link>
      <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">Prévia: é assim que a cliente vê no portal. Nada é enviado. O Pix copia e cola usa a sua chave padrão de verdade: dá para conferir no banco, só não confirme o pagamento.</p>
      <MinhasReservas reservas={reservas} demo />
      <PedirDatas hoje={hoje} pedidos={exemplo} demo />
    </div>
  );
}
