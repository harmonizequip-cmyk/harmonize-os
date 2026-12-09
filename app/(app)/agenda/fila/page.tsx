import { ListOrdered } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { hojeLocal } from "@/lib/period";
import HeroTela from "@/components/ui/HeroTela";
import { carregarPrazos, type PrazoComCliente } from "@/lib/carregar-prazos";
import { carregarFilaDatas, type DataNaFila } from "@/lib/carregar-fila-datas";
import FilaDatasClient from "./FilaDatasClient";

// Fila de datas (06/12/2026, pedido do dono): cada data pedida pelas clientes,
// com quem pediu em ordem de chegada. Quem pediu primeiro tem a preferência.
// Quem marcou uma reserva sai das filas das outras datas (lib/fila-datas.ts).
// Carga em lib/carregar-fila-datas.ts.
export const dynamic = "force-dynamic";

export default async function FilaDatasPage() {
  const hoje = hojeLocal();
  const supabase = createClient();
  let erro: string | null = null;
  let datas: DataNaFila[] = [];
  let passadas: DataNaFila[] = [];
  let equipamentos: { id: string; code: string; name: string }[] = [];
  let prazos: PrazoComCliente[] = [];
  let taxa: number | null = null;

  try {
    ({ datas, passadas, equipamentos } = await carregarFilaDatas(supabase, hoje));
    prazos = await carregarPrazos(supabase, hoje);
    const tx = await supabase.rpc("valor_taxa_atual");
    if (!tx.error && Number(tx.data) > 0) taxa = Number(tx.data);
  } catch (e) {
    erro = e instanceof Error ? e.message : String(e);
  }

  const comFila = datas.filter((d) => d.fila.length > 0);
  const pessoas = new Set(datas.flatMap((d) => d.fila.map((p) => p.clientId))).size;
  const disputadas = datas.filter((d) => d.fila.length > 1).length;

  return (
    <div className="space-y-4">
      <HeroTela
        etiqueta="Agenda"
        rotulo="Fila de datas"
        valor={comFila.length === 0 ? "Nenhuma data pedida" : `${comFila.length} ${comFila.length === 1 ? "data pedida" : "datas pedidas"}`}
        apoio="Quem pediu primeiro tem a preferência. Avisada que a data está livre, tem 24 horas para pagar a taxa (você pode prorrogar ou combinar outro prazo); se não pagar, a vez passa para a próxima. Quem reservou sai das outras datas."
        tom={comFila.length > 0 ? "alerta" : "ok"}
        chips={[
          { texto: `${pessoas} ${pessoas === 1 ? "pessoa" : "pessoas"} esperando`, icone: ListOrdered },
          ...(disputadas > 0 ? [{ texto: `${disputadas} com mais de uma pessoa`, icone: ListOrdered }] : []),
        ]}
      />
      <FilaDatasClient passadas={passadas} taxa={taxa} prazos={prazos} datas={datas} equipamentos={equipamentos} erro={erro} hoje={hoje} />
    </div>
  );
}
