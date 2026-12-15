"use client";

// Ceder a vaga (15/12/2026, pedido do dono): a cliente desistiu e outra já
// fica com o mesmo dia. Um toque cancela a reserva de quem desistiu e cria a
// da nova cliente no mesmo HIPRO, datas e horário, pela função
// ceder_vaga_agendamento (tudo numa transação). Só reserva de HIPRO sem
// locação criada.

import { useState } from "react";
import { createPortal } from "react-dom";
import { Repeat2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { avisar, confirmar } from "@/components/Dialogos";
import ClientPicker, { type ClientOption } from "@/components/ClientPicker";
import { formatCurrency, formatDate } from "@/lib/format";
import { avisarReservaCriada } from "@/lib/fila-datas";

const ROTULO: Record<string, string> = { hipro_1: "HIPRO 1", hipro_2: "HIPRO 2" };

export default function CederVagaBotao({
  eventId,
  eventType,
  clientId,
  clientName,
  dateStart,
  dateEnd,
  taxaPaga,
  clients,
  onCedido,
  className = "",
}: {
  eventId: string;
  eventType: string;
  clientId?: string | null;
  clientName?: string | null;
  dateStart: string;
  dateEnd?: string | null;
  taxaPaga?: boolean;
  clients: ClientOption[];
  onCedido: () => void;
  className?: string;
}) {
  const [aberto, setAberto] = useState(false);
  const [lista, setLista] = useState(clients);
  const [nova, setNova] = useState("");
  const [motivo, setMotivo] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  // Taxa paga de quem desistiu: o dono escolhe se vira crédito para ela (null = ainda não escolheu).
  const [credito, setCredito] = useState<boolean | null>(null);
  const [valorTaxa, setValorTaxa] = useState<number | null>(null);

  const hipro = ROTULO[eventType];
  if (!hipro) return null;
  const quem = clientName || "esta cliente";
  const quando =
    dateEnd && dateEnd > dateStart ? `de ${formatDate(dateStart)} a ${formatDate(dateEnd)}` : `em ${formatDate(dateStart)}`;
  const nomeNova = lista.find((c) => c.id === nova)?.name ?? "";

  async function ceder() {
    if (!nova) return setErro("Escolha quem fica com a vaga.");
    if (nova === clientId) return setErro("A vaga já é desta cliente. Escolha outra pessoa.");
    if (taxaPaga && credito === null) return setErro(`Escolha se a taxa que ${quem} pagou vira crédito para ela.`);
    const ok = await confirmar({
      titulo: `Passar a vaga para ${nomeNova}?`,
      texto:
        `A reserva de ${quem} é cancelada e ${nomeNova} fica com o ${hipro} ${quando}, no mesmo horário, como pré-reserva.` +
        (taxaPaga
          ? credito
            ? ` A taxa que ${quem} pagou${valorTaxa ? ` (${formatCurrency(valorTaxa)})` : ""} vira crédito para ela usar numa próxima locação.`
            : ` A taxa que ${quem} pagou fica como perdida, sem crédito.`
          : ""),
      confirmar: "Ceder a vaga",
    });
    if (!ok) return;
    setSalvando(true);
    setErro(null);
    const { error } = await createClient().rpc("ceder_vaga_agendamento", {
      p_event_id: eventId,
      p_nova_cliente: nova,
      p_motivo: motivo.trim() || null,
      p_credito_taxa: !!(taxaPaga && credito),
    });
    setSalvando(false);
    if (error) {
      const msg = error.message || "";
      if (/ceder_vaga_agendamento|function .* does not exist|schema cache/i.test(msg)) {
        return setErro("Falta rodar o SQL do ceder a vaga.");
      }
      return setErro(msg || "Não foi possível ceder a vaga. Tente novamente.");
    }
    setAberto(false);
    // Fila de datas: a nova cliente sai das outras datas que tinha pedido.
    avisarReservaCriada({ clientId: nova, nome: nomeNova, data: dateStart, ate: dateEnd && dateEnd > dateStart ? dateEnd : null });
    await avisar(`Pronto: ${nomeNova} ficou com a vaga e a reserva de ${quem} foi cancelada.`);
    onCedido();
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setAberto(true);
          setErro(null);
          setCredito(null);
          if (taxaPaga && valorTaxa === null) {
            void createClient()
              .from("calendar_events")
              .select("taxa_valor")
              .eq("id", eventId)
              .maybeSingle()
              .then(({ data }) => setValorTaxa(Number(data?.taxa_valor) || null));
          }
        }}
        className={`flex w-full items-center justify-center gap-2 rounded-xl border border-neutral-300 py-2.5 text-sm font-medium text-neutral-700 ${className}`}
      >
        <Repeat2 className="h-4 w-4" aria-hidden />
        Ceder a vaga para outra cliente
      </button>

      {aberto &&
        createPortal(
          <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/40 sm:items-center" onClick={() => !salvando && setAberto(false)}>
            <div
              className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-6 shadow-2xl sm:rounded-3xl"
              onClick={(e) => e.stopPropagation()}
            >
              <h2 className="mb-1 text-lg font-semibold text-neutral-900">Ceder a vaga</h2>
              <p className="mb-4 text-sm text-neutral-500">
                {quem} sai e outra pessoa fica com o {hipro} {quando}, sem precisar cancelar e reservar de novo.
              </p>

              <ClientPicker
                clients={lista}
                value={nova}
                onChange={(id) => {
                  setNova(id);
                  setErro(null);
                }}
                onClientCreated={(c) => {
                  setLista((l) => [...l, c]);
                  setNova(c.id);
                }}
                label="Quem fica com a vaga"
              />

              <label className="mb-1 mt-3 block text-xs font-medium text-neutral-600">Por que {quem} desistiu (opcional)</label>
              <input
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                placeholder="Ex.: filho doente"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
              />
              <p className="mt-2 text-xs text-neutral-500">
                Fica no cancelamento de {quem}: &quot;Cedeu a vaga para ...&quot;. A nova reserva nasce como pré-reserva, com a taxa
                pelas regras de sempre.
              </p>

              {taxaPaga && (
                <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <p className="text-sm font-medium text-neutral-800">
                    {quem} pagou a taxa de reserva{valorTaxa ? ` (${formatCurrency(valorTaxa)})` : ""}. Gerar crédito para ela?
                  </p>
                  <div className="mt-2 flex gap-2">
                    {[
                      { v: true, rotulo: "Sim, gerar crédito" },
                      { v: false, rotulo: "Não" },
                    ].map((o) => (
                      <button
                        key={o.rotulo}
                        type="button"
                        onClick={() => {
                          setCredito(o.v);
                          setErro(null);
                        }}
                        className={`flex-1 rounded-lg border py-2 text-sm font-medium ${
                          credito === o.v ? "border-brand-teal bg-brand-teal text-white" : "border-neutral-300 bg-white text-neutral-700"
                        }`}
                      >
                        {o.rotulo}
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-neutral-500">
                    {credito === true
                      ? "Fica como crédito em R$ na ficha dela e abate uma próxima locação. O dinheiro já recebido continua no caixa."
                      : credito === false
                        ? "A taxa fica como perdida, como num cancelamento comum."
                        : "Escolha uma das opções."}
                  </p>
                </div>
              )}

              {erro && <p className="mt-3 text-sm text-red-600">{erro}</p>}

              <div className="mt-5 flex gap-2">
                <button
                  type="button"
                  disabled={salvando}
                  onClick={() => setAberto(false)}
                  className="flex-1 rounded-xl border border-neutral-300 py-2.5 text-sm font-medium text-neutral-600"
                >
                  Voltar
                </button>
                <button
                  type="button"
                  disabled={salvando || !nova}
                  onClick={ceder}
                  className="flex-1 rounded-xl bg-brand-gradient py-2.5 text-sm font-medium text-white disabled:opacity-60"
                >
                  {salvando ? "Cedendo..." : "Ceder a vaga"}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
