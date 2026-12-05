import { createClient } from "@/lib/supabase/server";
import { hojeLocal } from "@/lib/period";
import PlanejadorLista from "../../(app)/planejador/PlanejadorLista";
import { carregarListaPlanejador } from "../../(app)/planejador/carregar";
import { clienteDoPortal } from "./carregar";
import ConviteTour from "@/components/planejador/ConviteTour";
import { carregarRecursosLiberados } from "@/lib/carregar-recursos";
import { estaLiberado } from "@/lib/recursos";
import { ProximaReserva } from "@/components/MinhasReservas";
import { lerMinhasReservas } from "@/lib/pedidos-data";

// As políticas planejamentos_select_cliente e pacientes_select_cliente só devolvem os dela.
export default async function PortalPage(props: { searchParams: Promise<{ paciente?: string }> }) {
  const searchParams = await props.searchParams;
  const supabase = createClient();
  const [carga, cliente, liberados] = await Promise.all([carregarListaPlanejador(supabase, true), clienteDoPortal(supabase), carregarRecursosLiberados(supabase)]);
  // Próxima reserva (pré-reserva ou reservado), com o recurso "datas-portal" liberado.
  const comReservas = estaLiberado(liberados, "datas-portal");
  const reservas = comReservas ? lerMinhasReservas((await supabase.rpc("minhas_reservas")).data) : [];
  const zap = reservas.length ? (await supabase.rpc("contato_harmonize")).data : null;
  return (
    <>
    {estaLiberado(liberados, "tour-planejador") && <ConviteTour />}
    <ProximaReserva reservas={reservas} whatsappHarmonize={typeof zap === "string" ? zap : null} />
    <PlanejadorLista
      portal
      nomeCliente={cliente?.profissional ?? null}
      planejamentos={carga.lista}
      pacientes={carga.pacientes}
      temCadastro={carga.temCadastro}
      clientes={[]}
      clienteInicial=""
      pacienteInicial={searchParams.paciente ?? ""}
      hoje={hojeLocal()}
      erro={carga.erro}
    />
    </>
  );
}
