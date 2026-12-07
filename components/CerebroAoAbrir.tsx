"use client";

// "O que ficou para trás" (pedido do dono, 07/12/2026). Na primeira abertura do
// app no dia (a partir das 6 h), o Cérebro mostra as clientes dos insights que
// ainda ninguém chamou e em que nada aconteceu (não marcou, não pagou, sem
// conversa registrada), com "Chamar" (abre a fila do insight) e "Por que não
// chamei?". O motivo vira anotação da cliente; "Não tive tempo" e "Esqueci"
// voltam a cobrar amanhã, os outros param de cobrar por aquele insight.
// Regras em lib/cerebro-cobranca.ts. Montado no layout de (app), fora da visualização.

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AlertTriangle, Brain, ChevronDown, ChevronUp, ListChecks, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { hojeLocal, somarDias } from "@/lib/period";
import { deveAbrirCartoes } from "@/lib/avisos-ao-abrir";
import { carregarAtualizacaoInsights } from "@/lib/carregar-atualizacao-insights";
import { registrarConversa } from "@/lib/registrar-conversa";
import { avisar } from "@/components/Dialogos";
import {
  CHAVE_COBRADO_EM,
  CHAVE_MOTIVOS,
  MOTIVOS_SEM_CONTATO,
  anotacaoDoMotivo,
  deveCobrarHoje,
  guardarMotivo,
  itensParaCobrar,
  lerMotivos,
  type ItemCobranca,
  type MotivoSemContato,
} from "@/lib/cerebro-cobranca";

interface ClienteInfo {
  id: string;
  nome: string;
  is_client: boolean | null;
}

interface InsightLido {
  id: string;
  titulo: string;
  status: string;
  impacto: number;
  client_ids: string[];
  created_at: string;
  contatos?: Record<string, string> | null;
}

function horaAgora(): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
}

export default function CerebroAoAbrir() {
  const pathname = usePathname();
  const [itens, setItens] = useState<ItemCobranca[]>([]);
  const [insights, setInsights] = useState<Map<string, InsightLido>>(new Map());
  const [clientes, setClientes] = useState<Map<string, ClienteInfo>>(new Map());
  const [aberto, setAberto] = useState(false);
  const [motivoDe, setMotivoDe] = useState<string | null>(null); // "insight|cliente"
  const [motivo, setMotivo] = useState<MotivoSemContato | null>(null);
  const [texto, setTexto] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [expandido, setExpandido] = useState<Set<string>>(new Set());

  useEffect(() => {
    let cancelado = false;
    const hoje = hojeLocal();
    try {
      if (!deveCobrarHoje(localStorage.getItem(CHAVE_COBRADO_EM), hoje, horaAgora())) return;
    } catch {
      return;
    }
    if (!deveAbrirCartoes(window.location.pathname, window.location.search)) return;
    (async () => {
      const supabase = createClient();
      const campos = "id, titulo, status, impacto, client_ids, created_at";
      const r1 = await supabase.from("insights").select(`${campos}, contatos`).eq("status", "novo").limit(100);
      const r = r1.error && /contatos/.test(r1.error.message) ? await supabase.from("insights").select(campos).eq("status", "novo").limit(100) : r1;
      if (cancelado || r.error) return;
      const lista = (r.data ?? []) as InsightLido[];
      let atualizacoes;
      try {
        atualizacoes = await carregarAtualizacaoInsights(supabase, lista, hoje);
      } catch {
        return;
      }
      const lidos = itensParaCobrar(lista, atualizacoes, lerMotivos(localStorage.getItem(CHAVE_MOTIVOS)), hoje);
      try {
        localStorage.setItem(CHAVE_COBRADO_EM, hoje);
      } catch {
        // sem armazenamento
      }
      if (cancelado || !lidos.length) return;
      const ids = Array.from(new Set(lidos.flatMap((i) => i.clientes)));
      const { data: cs } = await supabase.from("clients").select("id, name, display_name, treatment, is_client").in("id", ids);
      if (cancelado) return;
      setClientes(
        new Map(
          (cs ?? []).map((c) => [c.id, { id: c.id, nome: [c.treatment, c.display_name || c.name].filter(Boolean).join(" "), is_client: c.is_client }])
        )
      );
      setInsights(new Map(lista.map((i) => [i.id, i])));
      setItens(lidos);
      setTimeout(() => !cancelado && setAberto(true), 900);
    })();
    return () => {
      cancelado = true;
    };
    // Só na abertura do app.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (pathname?.startsWith("/pessoal")) setAberto(false);
  }, [pathname]);

  if (!aberto || !itens.length) return null;
  const total = itens.reduce((s, i) => s + i.clientes.length, 0);

  function tirar(insightId: string, clientId: string) {
    setItens((l) =>
      l.map((i) => (i.insightId === insightId ? { ...i, clientes: i.clientes.filter((c) => c !== clientId) } : i)).filter((i) => i.clientes.length)
    );
  }

  async function salvarMotivo(insightId: string, clientId: string) {
    if (!motivo) return;
    const insight = insights.get(insightId);
    const cliente = clientes.get(clientId);
    if (!insight) return;
    setSalvando(true);
    const supabase = createClient();
    const hoje = hojeLocal();
    const { error } = await supabase.rpc("salvar_anotacao_cliente", {
      p_client_id: clientId,
      p_texto: anotacaoDoMotivo(insight.titulo, motivo, texto),
      p_origem: "digitada",
    });
    if (error) {
      setSalvando(false);
      return avisar("Não consegui salvar o motivo. Confira a internet e tente de novo.", "erro");
    }
    if (motivo === "falei_por_fora") {
      // Conta como contato do insight e como conversa do Relacionamento.
      await registrarConversa(supabase, { clientId, ehCliente: !!cliente?.is_client, titulo: `Conversa (por fora, Cérebro): ${insight.titulo}`, hoje });
      const contatos = { ...(insight.contatos ?? {}), [clientId]: new Date().toISOString() };
      await supabase.from("insights").update({ contatos }).eq("id", insightId);
    }
    try {
      localStorage.setItem(CHAVE_MOTIVOS, JSON.stringify(guardarMotivo(lerMotivos(localStorage.getItem(CHAVE_MOTIVOS)), insightId, clientId, motivo, somarDias(hoje, 1))));
    } catch {
      // sem armazenamento: volta a perguntar amanhã
    }
    setSalvando(false);
    setMotivoDe(null);
    setMotivo(null);
    setTexto("");
    tirar(insightId, clientId);
  }

  return createPortal(
    <div className="fixed inset-0 z-[75] flex items-end justify-center bg-black/45 sm:items-center" onClick={() => setAberto(false)}>
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="flex items-center gap-2 text-base font-bold text-neutral-900">
              <Brain size={18} className="text-brand-teal-dark" /> O que ficou para trás
            </p>
            <p className="mt-0.5 text-[13px] text-neutral-500">
              {total === 1 ? "1 cliente" : `${total} clientes`} que o Cérebro indicou e você ainda não chamou.
            </p>
          </div>
          <button onClick={() => setAberto(false)} aria-label="Fechar" className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100">
            <X size={18} />
          </button>
        </div>

        <div className="mt-4 space-y-3">
          {itens.map((item) => {
            const mostrarTodas = expandido.has(item.insightId);
            const visiveis = mostrarTodas ? item.clientes : item.clientes.slice(0, 4);
            return (
              <div key={item.insightId} className="rounded-2xl border border-amber-200 bg-amber-50/60 p-3">
                <p className="flex items-start gap-1.5 text-sm font-semibold text-neutral-900">
                  <AlertTriangle size={15} className="mt-0.5 flex-shrink-0 text-amber-600" />
                  {item.titulo}
                </p>
                <p className="ml-5 text-[11.5px] text-amber-800">
                  {"🔥".repeat(Math.max(1, Math.min(3, item.impacto)))} Sugerido há {item.dias} {item.dias === 1 ? "dia" : "dias"}
                </p>
                <Link
                  href={`/insights?fila=${item.insightId}`}
                  onClick={() => setAberto(false)}
                  className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white"
                >
                  <ListChecks size={14} /> Chamar agora, uma por uma
                </Link>
                <ul className="mt-2 space-y-1.5">
                  {visiveis.map((id) => {
                    const chave = `${item.insightId}|${id}`;
                    const aberta = motivoDe === chave;
                    return (
                      <li key={id} className="rounded-xl bg-white p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <Link href={`/clientes/${id}`} onClick={() => setAberto(false)} className="min-w-0 truncate text-[13px] font-medium text-neutral-800">
                            {clientes.get(id)?.nome ?? "Cliente"}
                          </Link>
                          <button
                            onClick={() => {
                              setMotivoDe(aberta ? null : chave);
                              setMotivo(null);
                              setTexto("");
                            }}
                            className="flex-shrink-0 rounded-lg border border-neutral-200 px-2 py-1 text-[11.5px] text-neutral-600"
                          >
                            Por que não chamei?
                          </button>
                        </div>
                        {aberta && (
                          <div className="mt-2 space-y-2">
                            <div className="flex flex-wrap gap-1.5">
                              {MOTIVOS_SEM_CONTATO.map((m) => (
                                <button
                                  key={m.id}
                                  onClick={() => setMotivo(m.id)}
                                  className={`rounded-full border px-2.5 py-1 text-[12px] ${motivo === m.id ? "border-brand-teal bg-brand-teal text-white" : "border-neutral-200 text-neutral-700"}`}
                                >
                                  {m.rotulo}
                                </button>
                              ))}
                            </div>
                            <input
                              value={texto}
                              onChange={(e) => setTexto(e.target.value.slice(0, 300))}
                              placeholder={motivo === "outro" ? "Qual o motivo?" : "Detalhe (opcional)"}
                              className="w-full rounded-xl border border-neutral-200 px-3 py-2 text-sm"
                            />
                            <p className="text-[11px] text-neutral-500">
                              {motivo && MOTIVOS_SEM_CONTATO.find((m) => m.id === motivo)?.voltaAmanha
                                ? "Fica anotado e eu lembro de novo amanhã."
                                : "Fica anotado na cliente e o Cérebro leva em conta nas próximas sugestões."}
                            </p>
                            <button
                              disabled={!motivo || salvando || (motivo === "outro" && !texto.trim())}
                              onClick={() => salvarMotivo(item.insightId, id)}
                              className="w-full rounded-xl bg-neutral-900 py-2 text-xs font-semibold text-white disabled:opacity-40"
                            >
                              {salvando ? "Salvando..." : "Salvar motivo"}
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {item.clientes.length > 4 && (
                  <button
                    onClick={() =>
                      setExpandido((s) => {
                        const n = new Set(s);
                        if (n.has(item.insightId)) n.delete(item.insightId);
                        else n.add(item.insightId);
                        return n;
                      })
                    }
                    className="mt-1.5 flex w-full items-center justify-center gap-1 text-[11.5px] font-medium text-amber-800"
                  >
                    {mostrarTodas ? "Mostrar menos" : `Ver as ${item.clientes.length}`} {mostrarTodas ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-4 flex gap-2">
          <Link
            href="/insights"
            onClick={() => setAberto(false)}
            className="flex min-h-11 flex-1 items-center justify-center rounded-2xl border border-neutral-200 text-sm font-medium text-neutral-700"
          >
            Abrir o Cérebro
          </Link>
          <button onClick={() => setAberto(false)} className="min-h-11 flex-1 rounded-2xl bg-neutral-900 text-sm font-semibold text-white">
            Depois
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
