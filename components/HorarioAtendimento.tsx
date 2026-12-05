"use client";

// Horário na janela do atendimento da Agenda: lê o que está gravado e salva na hora
// (calendar_events.time_start/time_end). Para quando a cliente confirma o horário depois.

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { horaCurta, horarioParaGravar, problemaHorario, textoHorario } from "@/lib/horario";
import CampoHorario from "@/components/CampoHorario";

export default function HorarioAtendimento({ eventoId, onSalvo }: { eventoId: string; onSalvo?: () => void }) {
  const [gravado, setGravado] = useState<{ inicio: string; fim: string } | null>(null);
  const [inicio, setInicio] = useState("");
  const [fim, setFim] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let ativo = true;
    createClient()
      .from("calendar_events")
      .select("time_start, time_end")
      .eq("id", eventoId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!ativo) return;
        if (error) return setErro("Não consegui ler o horário.");
        const g = { inicio: horaCurta(data?.time_start) ?? "", fim: horaCurta(data?.time_end) ?? "" };
        setGravado(g);
        setInicio(g.inicio);
        setFim(g.fim);
      });
    return () => {
      ativo = false;
    };
  }, [eventoId]);

  if (!gravado) return erro ? <p className="text-xs text-rose-600">{erro}</p> : null;
  const mudou = inicio !== gravado.inicio || fim !== gravado.fim;

  async function salvar() {
    if (problemaHorario(inicio, fim)) return;
    setSalvando(true);
    setErro(null);
    const valores = horarioParaGravar(inicio, fim);
    const { error } = await createClient().from("calendar_events").update(valores).eq("id", eventoId);
    setSalvando(false);
    if (error) return setErro("Não consegui salvar o horário. Tente de novo.");
    const g = { inicio: horaCurta(valores.time_start) ?? "", fim: horaCurta(valores.time_end) ?? "" };
    setGravado(g);
    setInicio(g.inicio);
    setFim(g.fim);
    onSalvo?.();
  }

  return (
    <div>
      <CampoHorario
        rotulo={gravado.inicio ? `Horário: ${textoHorario(gravado.inicio, gravado.fim)}` : "Horário (opcional, se já combinado)"}
        inicio={inicio}
        fim={fim}
        onChange={(i, f) => {
          setInicio(i);
          setFim(f);
        }}
      />
      {mudou && (
        <button
          type="button"
          onClick={salvar}
          disabled={salvando || !!problemaHorario(inicio, fim)}
          className="mt-2 w-full rounded-xl bg-brand-teal py-2.5 text-sm font-semibold text-white disabled:opacity-50"
        >
          {salvando ? "Salvando..." : inicio ? "Salvar horário" : "Tirar horário"}
        </button>
      )}
      {erro && <p className="mt-1 text-xs text-rose-600">{erro}</p>}
    </div>
  );
}
