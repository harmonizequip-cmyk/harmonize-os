import { createClient } from "@/lib/supabase/server";
import { hojeLocal, primeiroDiaDoMes, ultimoDiaDoMes } from "@/lib/period";
import { ehFaltaSqlNotas, type NotaFiscal } from "@/lib/notas-fiscais";
import NotasFiscaisClient, { type ClienteLinha, type LocacaoLinha, type PedidaAntiga } from "./NotasFiscaisClient";

// Controle de notas fiscais (14/12/2026, pedido do dono): por mês, cada locação
// realizada com a situação da nota (sem nota, pedida, emitida, mandada, não
// precisa), os anexos e o resumo. Regras em lib/notas-fiscais.ts.
export default async function NotasFiscaisPage(props: { searchParams: Promise<{ mes?: string; aba?: string }> }) {
  const sp = await props.searchParams;
  const hoje = hojeLocal();
  const mes = /^\d{4}-\d{2}$/.test(sp.mes ?? "") ? `${sp.mes}-01` : primeiroDiaDoMes(hoje);
  const inicio = primeiroDiaDoMes(mes);
  const fim = ultimoDiaDoMes(mes);
  const ate = fim < hoje ? fim : hoje;
  const supabase = await createClient();

  let erro: string | null = null;
  let locacoes: LocacaoLinha[] = [];
  if (inicio <= hoje) {
    const { data, error } = await supabase
      .from("rentals_contabilizaveis")
      .select("id, client_id, event_date, event_date_end, shots, calculated_value, equipment_id")
      .gte("event_date", inicio)
      .lte("event_date", ate)
      .order("event_date", { ascending: false });
    if (error) erro = error.message;
    locacoes = (data ?? []) as LocacaoLinha[];
  }

  const idsLocacao = locacoes.map((l) => l.id);
  let notas: NotaFiscal[] = [];
  let faltaSql = false;
  let pedidas: PedidaAntiga[] = [];
  {
    const r = idsLocacao.length
      ? await supabase.from("notas_fiscais").select("*").in("rental_id", idsLocacao)
      : await supabase.from("notas_fiscais").select("id").limit(1);
    if (r.error) {
      if (ehFaltaSqlNotas(r.error)) faltaSql = true;
      else erro = erro ?? r.error.message;
    } else if (idsLocacao.length) notas = (r.data ?? []) as NotaFiscal[];
  }
  if (!faltaSql) {
    // Pedidas de qualquer mês, para o aviso de nota que não chegou.
    const { data, error } = await supabase
      .from("notas_fiscais")
      .select("*, clients(name, display_name), rentals(event_date)")
      .eq("status", "pedida")
      .order("pedida_em");
    if (error) erro = erro ?? error.message;
    pedidas = (data ?? []) as PedidaAntiga[];
  }

  const idsCliente = [...new Set(locacoes.map((l) => l.client_id))];
  let clientes: ClienteLinha[] = [];
  if (idsCliente.length) {
    const { data, error } = await supabase
      .from("clients")
      .select("id, name, display_name, treatment, clinic_name, contrato_nome, document, contrato_endereco, address, city, state, email, whatsapp")
      .in("id", idsCliente);
    if (error) erro = erro ?? error.message;
    clientes = (data ?? []) as ClienteLinha[];
  }
  const { data: equipamentos } = await supabase.from("equipments").select("id, name");

  return (
    <NotasFiscaisClient
      mes={inicio.slice(0, 7)}
      hoje={hoje}
      locacoes={locacoes}
      notas={notas}
      clientes={clientes}
      equipamentos={(equipamentos ?? []) as { id: string; name: string }[]}
      pedidas={pedidas}
      faltaSql={faltaSql}
      erro={erro}
      abaInicial={sp.aba}
    />
  );
}
