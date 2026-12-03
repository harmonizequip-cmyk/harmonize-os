"use client";

// "Onde vai ser?": só aparece quando a cliente tem mais de um endereço de
// atendimento (lib/enderecos-cliente.ts). O primeiro é o principal do cadastro
// (valor null). Na reserva nova devolve a escolha por onChange; na janela do
// atendimento (eventoId) grava na hora em calendar_events.local_atendimento.

import { useEffect, useState } from "react";
import { MapPin } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { lerLocal, locaisDaCliente, mesmoLocal, textoLocal, type LocalAtendimento } from "@/lib/enderecos-cliente";

export default function EscolherLocalAtendimento({
  clientId,
  valor,
  onChange,
  eventoId,
  onSalvo,
}: {
  clientId: string | null | undefined;
  valor?: LocalAtendimento | null;
  onChange?: (v: LocalAtendimento | null) => void;
  /** Atendimento já marcado: grava a troca na hora. */
  eventoId?: string;
  onSalvo?: () => void;
}) {
  const [locais, setLocais] = useState<LocalAtendimento[]>([]);
  const [atual, setAtual] = useState<LocalAtendimento | null>(valor ?? null);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let ativo = true;
    setLocais([]);
    if (!clientId) return;
    const sb = createClient();
    Promise.all([
      sb.from("clients").select("address, city, state, enderecos_extras").eq("id", clientId).maybeSingle(),
      eventoId ? sb.from("calendar_events").select("local_atendimento").eq("id", eventoId).maybeSingle() : Promise.resolve({ data: null, error: null }),
    ]).then(([cli, ev]) => {
      // Sem o SQL dos endereços a coluna não existe: não mostra nada.
      if (!ativo || cli.error || !cli.data) return;
      setLocais(locaisDaCliente(cli.data));
      if (eventoId && !ev.error) setAtual(lerLocal((ev.data as { local_atendimento?: unknown } | null)?.local_atendimento));
    });
    return () => {
      ativo = false;
    };
  }, [clientId, eventoId]);

  if (locais.length < 2) return null;
  const principal = locais[0];
  const escolhido = (l: LocalAtendimento, i: number) => (atual ? mesmoLocal(atual, l) : i === 0);

  async function escolher(l: LocalAtendimento, i: number) {
    const novo = i === 0 ? null : l;
    setErro(null);
    if (!eventoId) {
      setAtual(novo);
      onChange?.(novo);
      return;
    }
    setSalvando(true);
    const { error } = await createClient().from("calendar_events").update({ local_atendimento: novo }).eq("id", eventoId);
    setSalvando(false);
    if (error) return setErro("Não consegui trocar o local. Tente de novo.");
    setAtual(novo);
    onSalvo?.();
  }

  return (
    <div>
      <p className="mb-1 flex items-center gap-1 text-xs font-medium text-neutral-600">
        <MapPin size={13} /> Onde vai ser?
      </p>
      <div className="space-y-1.5">
        {locais.map((l, i) => {
          const marcado = escolhido(l, i);
          return (
            <button
              key={i}
              type="button"
              disabled={salvando}
              aria-pressed={marcado}
              onClick={() => escolher(l, i)}
              className={`w-full rounded-lg border px-3 py-2 text-left text-sm disabled:opacity-60 ${marcado ? "border-brand-teal bg-brand-teal/10 ring-1 ring-brand-teal" : "border-neutral-300 bg-white"}`}
            >
              <span className="font-semibold text-neutral-900">{textoLocal(l)}</span>
              {l === principal && <span className="ml-1.5 text-[11px] text-neutral-500">principal</span>}
              {l.endereco && <span className="block text-xs text-neutral-500">{l.endereco}</span>}
            </button>
          );
        })}
      </div>
      {erro && <p className="mt-1 text-xs text-rose-600">{erro}</p>}
    </div>
  );
}
