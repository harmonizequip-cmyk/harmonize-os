"use client";

import { avisarReservaCriada } from "@/lib/fila-datas";
import { useEffect, useState } from "react";
import { vezNaData, type InteressadoDia } from "@/lib/tirar-da-fila";
import VinculoCampanha, { vincularCampanha } from "@/components/VinculoCampanha";
import { createClient } from "@/lib/supabase/client";
import ClientPicker, { type ClientOption } from "@/components/ClientPicker";
import EscolherLocalAtendimento from "@/components/EscolherLocalAtendimento";
import CampoHorario from "@/components/CampoHorario";
import { horarioParaGravar, problemaHorario } from "@/lib/horario";
import type { LocalAtendimento } from "@/lib/enderecos-cliente";

import { hojeLocal } from "@/lib/period";
import { avisar, confirmar } from "@/components/Dialogos";
interface EquipmentOption {
  id: string;
  code: string;
  name: string;
}

// Reserva só o equipamento e a data na Agenda (status 'pre_reserva'), sem
// contagem de disparos e sem lançar nada no financeiro ainda. Quando o
// procedimento acontecer de verdade, essa mesma pré-reserva é finalizada
// (ver CalculadoraLocacaoModal, mode "finalize"), que aí sim cria a
// locação e a transação.
export default function ReservarHiproModal({
  clients,
  equipments,
  defaultDate,
  fixedClientId,
  fixedClientName,
  interessados,
  onClose,
  onCreated,
}: {
  clients: ClientOption[];
  equipments: EquipmentOption[];
  defaultDate?: string;
  fixedClientId?: string;
  fixedClientName?: string;
  /** Data → quem tem interesse (fila de datas), para avisar quem pediu antes. */
  interessados?: Record<string, InteressadoDia[]>;
  onClose: () => void;
  onCreated: () => void;
}) {
  const supabase = createClient();
  const [localClients, setLocalClients] = useState(clients);
  const [selectedClientId, setSelectedClientId] = useState("");
  const [equipmentId, setEquipmentId] = useState(equipments[0]?.id ?? "");
  const [eventDate, setEventDate] = useState(defaultDate ?? (() => hojeLocal())());
  const [dataFim, setDataFim] = useState("");
  const [horaInicio, setHoraInicio] = useState("");
  const [horaFim, setHoraFim] = useState("");
  const [notes, setNotes] = useState("");
  const [isMentoria, setIsMentoria] = useState(false);
  const [campanhaId, setCampanhaId] = useState("");
  // Cliente com mais de um endereço: onde vai ser (null = principal do cadastro).
  const [local, setLocal] = useState<LocalAtendimento | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isFixedClient = !!fixedClientId;
  const clientId = isFixedClient ? fixedClientId! : selectedClientId;
  const clientName = isFixedClient ? fixedClientName ?? "" : localClients.find((c) => c.id === clientId)?.name ?? "";

  // Equipamento ocupado no período (reserva não cancelada ou bloqueio): ao
  // trocar a data, se o escolhido já está ocupado e o outro está livre, já
  // deixa o livre selecionado. Escolher à mão depois continua valendo.
  const [ocupados, setOcupados] = useState<Set<string>>(new Set());
  useEffect(() => {
    let active = true;
    if (!eventDate) return;
    const fim = dataFim && dataFim > eventDate ? dataFim : eventDate;
    Promise.all([
      supabase
        .from("calendar_events")
        .select("equipment_id")
        .neq("status", "cancelada")
        .not("equipment_id", "is", null)
        .lte("date_start", fim)
        .gte("date_end", eventDate),
      supabase.from("bloqueios_equipamento").select("equipment_id").lte("data_inicio", fim).gte("data_fim", eventDate),
    ]).then(([{ data: evs }, { data: blq }]) => {
      if (!active) return;
      const ids = new Set<string>([...(evs ?? []), ...(blq ?? [])].map((r: any) => r.equipment_id).filter(Boolean));
      setOcupados(ids);
      setEquipmentId((atual) => {
        if (!ids.has(atual)) return atual;
        const livre = equipments.find((eq) => !ids.has(eq.id));
        return livre ? livre.id : atual;
      });
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventDate, dataFim]);

  // E7: aviso (não bloqueia) quando o mesmo cliente já tem outro HIPRO
  // reservado no mesmo dia — cenário mais provável de ser engano de
  // digitação do que um caso real de dois procedimentos no mesmo dia.
  const [outroEquipAviso, setOutroEquipAviso] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setOutroEquipAviso(null);
    if (!clientId || !equipmentId || !eventDate) return;
    supabase
      .from("calendar_events")
      .select("equipment_id, equipments(name)")
      .eq("client_id", clientId)
      .eq("date_start", eventDate)
      .neq("status", "cancelada")
      .not("equipment_id", "is", null)
      .neq("equipment_id", equipmentId)
      .limit(1)
      .then(({ data }) => {
        if (!active) return;
        const outro = data?.[0] as any;
        if (!outro) return;
        const outroNome = (Array.isArray(outro.equipments) ? outro.equipments[0] : outro.equipments)?.name ?? "outro equipamento";
        setOutroEquipAviso(`⚠️ ${clientName || "Este cliente"} já tem uma reserva no ${outroNome} neste mesmo dia. Confirme se não é engano antes de reservar também aqui.`);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId, equipmentId, eventDate]);

  async function handleSave() {
    if (!clientId || !equipmentId || !eventDate) {
      setError("Preencha cliente, equipamento e data.");
      return;
    }
    if (dataFim && dataFim <= eventDate) {
      setError("A data final precisa ser depois da data inicial.");
      return;
    }
    const erroHorario = problemaHorario(horaInicio, horaFim);
    if (erroHorario) {
      setError(erroHorario);
      return;
    }
    const ok = await confirmar(
      outroEquipAviso
        ? { titulo: "Reservar mesmo assim?", texto: outroEquipAviso, confirmar: "Reservar" }
        : {
            titulo: "Reservar este equipamento para essa data?",
            texto: "A contagem de disparos e o valor entram depois, quando o procedimento acontecer.",
            confirmar: "Reservar",
          }
    );
    if (!ok) return;
    setSaving(true);
    setError(null);

    const equipment = equipments.find((e) => e.id === equipmentId);

    const { error: insertError } = await supabase.from("calendar_events").insert({
      event_type: equipment?.code ?? "outros",
      title: `Reserva HIPRO - ${clientName}`,
      client_id: clientId,
      equipment_id: equipmentId,
      date_start: eventDate,
      date_end: dataFim || eventDate,
      status: "pre_reserva",
      notes: notes || null,
      is_mentoria: isMentoria,
      // Horário só quando já combinado (vazio = sem horário).
      ...horarioParaGravar(horaInicio, horaFim),
      // Só vai quando não é o principal (sem o SQL dos endereços, a escolha nem aparece).
      ...(local ? { local_atendimento: local } : {}),
    });

    setSaving(false);

    if (insertError) {
      if ((insertError as { code?: string }).code === "23P01") {
        setError(`⚠️ ${equipment?.name ?? "Esse equipamento"} já está reservado nessa data.`);
      } else {
        setError(insertError.message || "Não foi possível salvar a reserva. Tente novamente.");
      }
      return;
    }

    // A reserva já está gravada; se a ligação com a campanha falhar, avisa mas não desfaz nada.
    if (campanhaId) {
      const erroCampanha = await vincularCampanha(supabase, campanhaId, clientId);
      if (erroCampanha) await avisar(`Reserva criada, mas não consegui ligar à campanha: ${erroCampanha} Marque "Agendou" na aba Resultado da campanha.`, "erro");
    }

    // Fila de datas: ela sai das outras datas que pediu; o host pergunta se alguma fica.
    avisarReservaCriada({ clientId, nome: clientName, data: eventDate, ate: dataFim || eventDate });
    onCreated();
  }

  return (
    <div className="fixed inset-0 z-20 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white/90 p-6 shadow-2xl backdrop-blur-2xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mb-1 text-lg font-semibold text-neutral-900">Reservar HIPRO Day</h2>
        <p className="mb-4 text-xs text-neutral-400">
          Trava a data no equipamento sem exigir contagem de disparos. Finalize com a contagem depois de realizado.
        </p>

        <div className="space-y-3">
          {isFixedClient ? (
            <div>
              <label className="mb-1 block text-xs font-medium text-neutral-600">Cliente</label>
              <p className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm text-neutral-700">
                {fixedClientName}
              </p>
            </div>
          ) : (
            <ClientPicker
              clients={localClients}
              value={selectedClientId}
              onChange={setSelectedClientId}
              onClientCreated={(c) => setLocalClients((prev) => [...prev, c])}
            />
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-600">Equipamento</label>
            <select
              value={equipmentId}
              onChange={(e) => setEquipmentId(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            >
              {equipments.map((eq) => (
                <option key={eq.id} value={eq.id}>
                  {eq.name}
                  {ocupados.has(eq.id) ? " (já ocupado nesta data)" : ""}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-600">Data</label>
            <input
              type="date"
              value={eventDate}
              onChange={(e) => setEventDate(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            />
          </div>

          {(() => {
            const lista = interessados?.[eventDate] ?? [];
            if (lista.length === 0) return null;
            const vez = vezNaData(lista);
            const outra = vez && clientId && vez.clientId !== clientId;
            return (
              <div className={`space-y-1.5 rounded-lg border p-3 text-xs ${outra ? "border-amber-300 bg-amber-50 text-amber-900" : "border-violet-200 bg-violet-50 text-violet-900"}`}>
                <p className="font-semibold">
                  {outra
                    ? `${vez!.nome} pediu esta data antes e tem a preferência. Confirme com ela antes de reservar para outra pessoa.`
                    : `${lista.length === 1 ? "1 pessoa tem" : `${lista.length} pessoas têm`} interesse nesta data:`}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {lista.map((p) => {
                    const podeEscolher = !isFixedClient && localClients.some((c) => c.id === p.clientId);
                    return (
                      <button
                        key={p.clientId}
                        type="button"
                        disabled={!podeEscolher}
                        onClick={() => setSelectedClientId(p.clientId)}
                        className={`rounded-full px-2 py-1 font-semibold ${p.clientId === clientId ? "bg-violet-700 text-white" : "bg-white text-neutral-800 ring-1 ring-neutral-200"} disabled:cursor-default`}
                      >
                        {p.posicao}ª {p.nome}
                        {p.prazoVencido ? " (prazo vencido)" : ""}
                      </button>
                    );
                  })}
                </div>
                {!isFixedClient && <p className="text-[11px] opacity-80">Toque no nome para reservar para ela.</p>}
              </div>
            );
          })()}

          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-600">
              Data final (só se for mais de um dia)
            </label>
            <input
              type="date"
              value={dataFim}
              min={eventDate}
              onChange={(e) => setDataFim(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            />
            {dataFim && (
              <p className="mt-1 text-xs text-neutral-500">Uma reserva só, com uma taxa de reserva só.</p>
            )}
          </div>

          <CampoHorario
            inicio={horaInicio}
            fim={horaFim}
            onChange={(i, f) => {
              setHoraInicio(i);
              setHoraFim(f);
            }}
          />

          <EscolherLocalAtendimento key={clientId} clientId={clientId} valor={local} onChange={setLocal} />

          <VinculoCampanha clientId={clientId} valor={campanhaId} onChange={setCampanhaId} />

          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-600">Observação</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            />
          </div>

          {/* Só destaque visual na Agenda (ver EVENT_META em
              AgendaClient.tsx) — continua reservando o equipamento
              normalmente, com a mesma proteção contra duplo-agendamento. */}
          <label className="flex items-center gap-2 text-sm text-neutral-600">
            <input
              type="checkbox"
              checked={isMentoria}
              onChange={(e) => setIsMentoria(e.target.checked)}
              className="h-4 w-4 rounded border-neutral-300 text-brand-teal focus:ring-brand-teal"
            />
            Esta reserva é para mentoria
          </label>
        </div>

        {outroEquipAviso && (
          <p className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-800">
            {outroEquipAviso}
          </p>
        )}

        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

        <div className="mt-5 flex gap-2">
          <button
            onClick={onClose}
            className="flex-1 rounded-xl border border-neutral-300 py-2.5 text-sm font-medium text-neutral-600"
          >
            Cancelar
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="flex-1 rounded-xl bg-brand-gradient py-2.5 text-sm font-medium text-white shadow-glow-teal transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60 disabled:hover:brightness-100"
          >
            {saving ? "Reservando..." : "Reservar"}
          </button>
        </div>
      </div>
    </div>
  );
}
