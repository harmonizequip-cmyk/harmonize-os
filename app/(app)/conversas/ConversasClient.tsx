"use client";

// Lista das conversas do WhatsApp: busca, filtros (Todas, Não lidas, Sem
// cliente, Arquivadas), não lidas primeiro. Atualiza sozinha a cada 15 s
// enquanto a tela está à vista (o app não usa realtime).

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Clock, MessagesSquare, Search, UserRoundX } from "lucide-react";
import { linkConversa } from "@/lib/atalhos";
import {
  filtrarConversas,
  horaNaLista,
  janelaAberta,
  nomeDaConversa,
  ordenarConversas,
  type ClienteDaConversa,
  type ConversaWa,
  type FiltroConversas,
} from "@/lib/whatsapp";
import { useRepetirVisivel } from "./usar-repetir-visivel";

const FILTROS: { id: FiltroConversas; rotulo: string }[] = [
  { id: "todas", rotulo: "Todas" },
  { id: "nao_lidas", rotulo: "Não lidas" },
  { id: "sem_cliente", rotulo: "Sem cliente" },
  { id: "arquivadas", rotulo: "Arquivadas" },
];

export default function ConversasClient({
  conversas,
  clientes,
  hoje,
  filtroInicial,
  semConversaCom,
}: {
  conversas: ConversaWa[];
  clientes: Record<string, ClienteDaConversa>;
  hoje: string;
  filtroInicial?: string;
  semConversaCom: string | null;
}) {
  const router = useRouter();
  const [busca, setBusca] = useState("");
  const [filtro, setFiltro] = useState<FiltroConversas>(
    FILTROS.some((f) => f.id === filtroInicial) ? (filtroInicial as FiltroConversas) : "todas"
  );
  const atualizar = useCallback(() => router.refresh(), [router]);
  useRepetirVisivel(atualizar);

  const nomeDe = useCallback((c: ConversaWa) => nomeDaConversa(c, c.client_id ? clientes[c.client_id] : null), [clientes]);
  const lista = useMemo(() => ordenarConversas(filtrarConversas(conversas, filtro, busca, nomeDe)), [conversas, filtro, busca, nomeDe]);
  const contagem = useMemo(
    () => ({
      todas: conversas.filter((c) => !c.arquivada).length,
      nao_lidas: conversas.filter((c) => !c.arquivada && c.nao_lidas > 0).length,
      sem_cliente: conversas.filter((c) => !c.arquivada && !c.client_id).length,
      arquivadas: conversas.filter((c) => c.arquivada).length,
    }),
    [conversas]
  );

  return (
    <div className="space-y-3">
      {semConversaCom && (
        <section className="cartao p-4 text-[13px] text-neutral-600">
          Ainda não há conversa com <span className="font-semibold text-neutral-900">{semConversaCom}</span> pelo WhatsApp da Harmonize
          no app. Quando ela escrever (ou você escrever pelo celular), a conversa aparece aqui.
        </section>
      )}

      {conversas.length === 0 ? (
        <section className="cartao p-5 text-center">
          <MessagesSquare className="mx-auto text-neutral-300" size={32} />
          <p className="mt-2 text-sm font-semibold text-neutral-800">Nenhuma conversa ainda</p>
          <p className="mt-1 text-[13px] text-neutral-500">
            Quando o WhatsApp da Harmonize for ligado, as conversas aparecem aqui.
          </p>
        </section>
      ) : (
        <>
          <label className="cartao flex items-center gap-2 px-3 py-2.5">
            <Search size={17} className="flex-shrink-0 text-neutral-400" />
            <input
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Buscar nome, telefone ou mensagem"
              className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-neutral-400"
            />
          </label>

          <div className="flex gap-1.5 overflow-x-auto pb-0.5">
            {FILTROS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFiltro(f.id)}
                className={`flex-shrink-0 rounded-full px-3 py-1.5 text-xs font-bold transition ${
                  filtro === f.id ? "bg-neutral-900 text-white" : "bg-white text-neutral-600 ring-1 ring-neutral-200"
                }`}
              >
                {f.rotulo} · {contagem[f.id]}
              </button>
            ))}
          </div>

          {lista.length === 0 ? (
            <section className="cartao p-5 text-center text-sm text-neutral-500">Nenhuma conversa neste filtro.</section>
          ) : (
            <ul className="cartao divide-y divide-neutral-100 overflow-hidden">
              {lista.map((c) => {
                const nome = nomeDe(c);
                const aberta = janelaAberta(c.janela_ate);
                return (
                  <li key={c.id}>
                    <Link href={linkConversa(c.id)} className="flex items-start gap-3 px-4 py-3 active:bg-neutral-50">
                      <span className="mt-0.5 flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-emerald-50 text-sm font-bold text-emerald-700">
                        {nome.replace(/[^A-Za-zÀ-ú0-9]/g, "").charAt(0).toUpperCase() || "?"}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                          <span className={`min-w-0 flex-1 truncate text-[15px] ${c.nao_lidas > 0 ? "font-bold text-neutral-900" : "font-semibold text-neutral-800"}`}>
                            {nome}
                          </span>
                          <span className={`flex-shrink-0 text-[11px] ${c.nao_lidas > 0 ? "font-bold text-emerald-700" : "text-neutral-400"}`}>
                            {horaNaLista(c.ultima_em, hoje)}
                          </span>
                        </span>
                        <span className="mt-0.5 flex items-center gap-2">
                          <span className={`min-w-0 flex-1 truncate text-[13px] ${c.nao_lidas > 0 ? "text-neutral-800" : "text-neutral-500"}`}>
                            {c.ultima_direcao === "saida" && <span className="text-neutral-400">Você: </span>}
                            {c.ultima_mensagem ?? "Sem mensagens"}
                          </span>
                          {c.nao_lidas > 0 && (
                            <span className="flex h-5 min-w-5 flex-shrink-0 items-center justify-center rounded-full bg-emerald-600 px-1.5 text-[11px] font-bold text-white">
                              {c.nao_lidas}
                            </span>
                          )}
                        </span>
                        <span className="mt-1 flex flex-wrap gap-1.5">
                          {!c.client_id && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-bold text-amber-700">
                              <UserRoundX size={11} /> Sem cliente ligada
                            </span>
                          )}
                          {!aberta && c.ultima_em && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-neutral-100 px-2 py-0.5 text-[10.5px] font-bold text-neutral-500">
                              <Clock size={11} /> Fora das 24 h
                            </span>
                          )}
                        </span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
