"use client";

// Lista do "O que a IA fez": filtro (Todas, Sugestões e cada tipo), ações por
// dia (mais recente primeiro) e os botões de cada ação.

import { useMemo, useState } from "react";
import {
  ROTULO_TIPO_ACAO,
  acoesPorDia,
  filtrarAcoes,
  type AcaoIa,
  type FiltroAcoesIa,
  type TipoAcaoIa,
} from "@/lib/whatsapp-ia";
import { rotuloDia } from "@/lib/whatsapp";
import { useSomenteLeitura } from "@/components/SomenteLeitura";
import AcaoIaLinha from "../AcaoIaLinha";

export default function AcoesIaClient({
  acoes: iniciais,
  nomes,
  nomesConversa,
  hoje,
  filtroInicial,
}: {
  acoes: AcaoIa[];
  nomes: Record<string, string>;
  nomesConversa: Record<string, string>;
  hoje: string;
  filtroInicial?: string;
}) {
  const somenteLeitura = useSomenteLeitura();
  const [acoes, setAcoes] = useState(iniciais);
  const tiposPresentes = useMemo(() => [...new Set(acoes.map((a) => a.tipo))] as TipoAcaoIa[], [acoes]);
  const validos: FiltroAcoesIa[] = ["todas", "sugestoes", ...tiposPresentes];
  const [filtro, setFiltro] = useState<FiltroAcoesIa>(
    validos.includes(filtroInicial as FiltroAcoesIa) ? (filtroInicial as FiltroAcoesIa) : "todas"
  );
  const lista = useMemo(() => filtrarAcoes(acoes, filtro), [acoes, filtro]);
  const dias = useMemo(() => acoesPorDia(lista), [lista]);
  const opcoes: { id: FiltroAcoesIa; rotulo: string; n: number }[] = [
    { id: "todas", rotulo: "Todas", n: acoes.length },
    { id: "sugestoes", rotulo: "Sugestões", n: acoes.filter((a) => a.status === "sugerida").length },
    ...tiposPresentes.map((t) => ({ id: t as FiltroAcoesIa, rotulo: ROTULO_TIPO_ACAO[t], n: acoes.filter((a) => a.tipo === t).length })),
  ];

  return (
    <div className="space-y-3">
      <div className="flex gap-1.5 overflow-x-auto pb-0.5">
        {opcoes.map((o) => (
          <button
            key={o.id}
            type="button"
            onClick={() => setFiltro(o.id)}
            className={`flex-shrink-0 rounded-full px-3 py-1.5 text-xs font-bold transition ${
              filtro === o.id ? "bg-neutral-900 text-white" : "bg-white text-neutral-600 ring-1 ring-neutral-200"
            }`}
          >
            {o.rotulo} · {o.n}
          </button>
        ))}
      </div>

      {dias.length === 0 ? (
        <section className="cartao p-5 text-center text-sm text-neutral-500">
          {filtro === "sugestoes" ? "Nenhuma sugestão esperando você." : "Nada nos últimos 7 dias."}
        </section>
      ) : (
        dias.map((d) => (
          <section key={d.dia} className="cartao px-4 py-2">
            <p className="pt-1 text-[12px] font-bold uppercase tracking-wide text-neutral-500">{rotuloDia(d.dia, hoje)}</p>
            <ul className="divide-y divide-neutral-100">
              {d.acoes.map((a) => (
                <AcaoIaLinha
                  key={a.id}
                  acao={a}
                  somenteLeitura={somenteLeitura}
                  nomeCliente={a.client_id ? nomes[a.client_id] ?? null : nomesConversa[a.conversa_id] ?? null}
                  mostrarConversa
                  onMudou={(nova) => setAcoes((l) => l.map((x) => (x.id === nova.id ? nova : x)))}
                />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
