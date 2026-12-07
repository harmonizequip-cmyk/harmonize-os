"use client";

// Lista das conversas do WhatsApp: busca, filtros (Todas, Não lidas, Esperando
// você, Sem cliente, Arquivadas e, com a IA, Quentes, Mornos e Frios), não lidas
// primeiro. "Sem resposta há ..." quando a última mensagem é dela; temperatura e
// chips do que a IA viu (datas pedidas, comprovante, lead novo). Atualiza
// sozinha a cada 15 s enquanto a tela está à vista (o app não usa realtime).

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Clock, Flame, Hourglass, MessagesSquare, Search, Snowflake, Sparkles, Thermometer, UserRoundX } from "lucide-react";
import { linkConversa } from "@/lib/atalhos";
import {
  esperandoResposta,
  filtrarConversas,
  horaNaLista,
  janelaAberta,
  nomeDaConversa,
  ordenarConversas,
  type ClienteDaConversa,
  type ConversaWa,
  type FiltroConversas,
} from "@/lib/whatsapp";
import { ROTULO_TEMPERATURA, chipsDaConversa, type AcaoIa, type ChipIa, type Temperatura } from "@/lib/whatsapp-ia";
import { useRepetirVisivel } from "./usar-repetir-visivel";

const FILTROS: { id: FiltroConversas; rotulo: string; ia?: boolean }[] = [
  { id: "todas", rotulo: "Todas" },
  { id: "nao_lidas", rotulo: "Não lidas" },
  { id: "esperando", rotulo: "Esperando você" },
  { id: "quentes", rotulo: "Quentes", ia: true },
  { id: "mornos", rotulo: "Mornos", ia: true },
  { id: "frios", rotulo: "Frios", ia: true },
  { id: "sem_cliente", rotulo: "Sem cliente" },
  { id: "arquivadas", rotulo: "Arquivadas" },
];

const COR_TEMPERATURA: Record<Temperatura, string> = {
  quente: "bg-rose-50 text-rose-700",
  morno: "bg-amber-50 text-amber-700",
  frio: "bg-sky-50 text-sky-700",
};
const ICONE_TEMPERATURA: Record<Temperatura, typeof Flame> = { quente: Flame, morno: Thermometer, frio: Snowflake };

const COR_CHIP: Record<ChipIa["tom"], string> = {
  verde: "bg-emerald-50 text-emerald-700",
  ambar: "bg-amber-50 text-amber-700",
  rosa: "bg-pink-50 text-pink-700",
  azul: "bg-sky-50 text-sky-700",
  cinza: "bg-neutral-100 text-neutral-600",
};

const COR_ESPERA = {
  normal: "bg-neutral-100 text-neutral-600",
  ambar: "bg-amber-50 text-amber-700",
  vermelho: "bg-rose-50 text-rose-700",
} as const;

export default function ConversasClient({
  conversas,
  clientes,
  hoje,
  filtroInicial,
  semConversaCom,
  acoesIa = [],
  temIa = false,
}: {
  conversas: ConversaWa[];
  acoesIa?: AcaoIa[];
  temIa?: boolean;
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
  const [agora, setAgora] = useState(() => new Date());
  const atualizar = useCallback(() => {
    setAgora(new Date());
    router.refresh();
  }, [router]);
  useRepetirVisivel(atualizar);
  const chipsPorConversa = useMemo(() => {
    const porConversa = new Map<string, AcaoIa[]>();
    for (const a of acoesIa) porConversa.set(a.conversa_id, [...(porConversa.get(a.conversa_id) ?? []), a]);
    const mapa = new Map<string, ChipIa[]>();
    for (const [id, l] of porConversa) mapa.set(id, chipsDaConversa(l));
    return mapa;
  }, [acoesIa]);
  const filtros = FILTROS.filter((f) => !f.ia || temIa);

  const nomeDe = useCallback((c: ConversaWa) => nomeDaConversa(c, c.client_id ? clientes[c.client_id] : null), [clientes]);
  const lista = useMemo(() => ordenarConversas(filtrarConversas(conversas, filtro, busca, nomeDe)), [conversas, filtro, busca, nomeDe]);
  const contagem = useMemo(() => {
    const ativas = conversas.filter((c) => !c.arquivada);
    const r: Record<FiltroConversas, number> = {
      todas: ativas.length,
      nao_lidas: ativas.filter((c) => c.nao_lidas > 0).length,
      esperando: ativas.filter((c) => esperandoResposta(c, agora)).length,
      quentes: ativas.filter((c) => c.ia_temperatura === "quente").length,
      mornos: ativas.filter((c) => c.ia_temperatura === "morno").length,
      frios: ativas.filter((c) => c.ia_temperatura === "frio").length,
      sem_cliente: ativas.filter((c) => !c.client_id).length,
      arquivadas: conversas.filter((c) => c.arquivada).length,
    };
    return r;
  }, [conversas, agora]);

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
            {filtros.map((f) => (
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
                const espera = esperandoResposta(c, agora);
                const temp = c.ia_temperatura ?? null;
                const IconeTemp = temp ? ICONE_TEMPERATURA[temp] : null;
                const chips = chipsPorConversa.get(c.id) ?? [];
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
                          {espera && (
                            <span suppressHydrationWarning className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${COR_ESPERA[espera.nivel]}`}>
                              <Hourglass size={11} /> {espera.texto}
                            </span>
                          )}
                          {temp && IconeTemp && (
                            <span
                              title={c.ia_temperatura_motivo ?? undefined}
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${COR_TEMPERATURA[temp]}`}
                            >
                              <IconeTemp size={11} /> {ROTULO_TEMPERATURA[temp]}
                            </span>
                          )}
                          {chips.map((ch) => (
                            <span key={ch.texto} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${COR_CHIP[ch.tom]}`}>
                              <Sparkles size={11} /> {ch.texto}
                            </span>
                          ))}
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
                        {temp && c.ia_temperatura_motivo && (
                          <span className="mt-1 block truncate text-[11.5px] text-neutral-500">{c.ia_temperatura_motivo}</span>
                        )}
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
