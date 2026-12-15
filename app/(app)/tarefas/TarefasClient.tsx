"use client";

import { useClientesEspecializacao } from "@/lib/usar-especializacao";
import { useEffect, useMemo, useState } from "react";
import MenuAtalhosCliente from "@/components/MenuAtalhosCliente";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { buildWhatsAppLink, formatDate } from "@/lib/format";
import { mensagemDaTarefa } from "@/lib/tarefa-mensagem";
import { usePreferencias } from "@/lib/usar-preferencias";
import TaxaRecebidaBotao from "@/components/TaxaRecebidaBotao";
import ModoFila from "./ModoFila";
import { Atalho, Atalhos, LinkCliente } from "@/components/Atalhos";
import { linkEvento } from "@/lib/atalhos";

import { hojeLocal } from "@/lib/period";
import { confirmar, avisar } from "@/components/Dialogos";
import HeroTela from "@/components/ui/HeroTela";
import { AlarmClock, CheckCircle2 } from "lucide-react";
export interface TarefaRow {
  id: string;
  client_id: string | null;
  client_name: string | null;
  type: "contato_inicial" | "followup" | "manual" | "recontato" | "confirmacao" | "pos_locacao" | "cobranca_taxa";
  follow_up_number: number | null;
  title: string;
  due_date: string;
  completed_at: string | null;
  client_whatsapp?: string | null;
  client_treatment?: string | null;
  client_display_name?: string | null;
  // Reserva de onde a tarefa veio (cobrança de taxa, confirmação, pós-locação).
  event_id?: string | null;
  event_date?: string | null;
  event_taxa_status?: string | null;
}

// Visão única de todas as tarefas do sistema — as automáticas do funil e as
// manuais, pendentes e concluídas — porque o painel do Funil só mostra as
// pendentes, e às vezes você quer conferir o que já foi feito ou procurar
// algo sem precisar navegar pelas etapas do funil.
export default function TarefasClient({
  initialPendentes,
  initialConcluidas,
  valorTaxa,
}: {
  initialPendentes: TarefaRow[];
  initialConcluidas: TarefaRow[];
  valorTaxa?: number;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const supabase = createClient();
  // Textos de Configurações > Mensagens.
  const modelosMensagem = usePreferencias().mensagens;
  const especializacao = useClientesEspecializacao();
  const [pendentes, setPendentes] = useState(initialPendentes);
  const [concluidas, setConcluidas] = useState(initialConcluidas);
  const [taskBusyId, setTaskBusyId] = useState<string | null>(null);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  // Adiar (pendente -> nova data): não tem regra de negócio nenhuma por
  // trás, é só trocar due_date — por isso vai direto, sem RPC.
  const [adiarTaskId, setAdiarTaskId] = useState<string | null>(null);
  const [adiarData, setAdiarData] = useState("");
  const [adiarErro, setAdiarErro] = useState<string | null>(null);

  // Desfazer conclusão: tarefa de funil pode ter criado a tarefa de
  // follow-up seguinte ao ser concluída, então passa pela RPC
  // desfazer_conclusao_tarefa (leva V), que cuida de desfazer isso com
  // segurança (ou bloquear se a tarefa seguinte já foi mexida).
  const [desfazerErro, setDesfazerErro] = useState<Record<string, string>>({});
  const [filaAberta, setFilaAberta] = useState(false);

  // Aviso das 7h30 com tarefas atrasadas abre /tarefas?fila=1.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("fila") !== "1") return;
    url.searchParams.delete("fila");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    setFilaAberta(true);
  }, []);

  useEffect(() => {
    setPendentes(initialPendentes);
  }, [initialPendentes]);

  useEffect(() => {
    setConcluidas(initialConcluidas);
  }, [initialConcluidas]);

  // Chegando aqui pela busca global (ver components/GlobalSearch.tsx),
  // a tarefa achada vem com o id em ?highlight= — abre ela expandida e
  // rola até ela, pra não precisar procurar de novo na lista.
  useEffect(() => {
    const highlight = searchParams.get("highlight");
    if (!highlight) return;
    setExpandedTaskId(highlight);
    const el = document.getElementById(`task-${highlight}`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [searchParams]);

  const term = search.trim().toLowerCase();
  // /tarefas?cliente=<id>: atalho do menu dos cartões, só as tarefas daquela cliente.
  const clienteFiltro = searchParams.get("cliente");
  const nomeClienteFiltro = clienteFiltro
    ? [...pendentes, ...concluidas].find((t) => t.client_id === clienteFiltro)?.client_name ?? "esta cliente"
    : null;
  const filtrar = (lista: TarefaRow[]) =>
    lista.filter(
      (t) =>
        (!clienteFiltro || t.client_id === clienteFiltro) &&
        (!term || t.title.toLowerCase().includes(term) || (t.client_name ?? "").toLowerCase().includes(term))
    );
  const filteredPendentes = useMemo(() => filtrar(pendentes), [pendentes, term, clienteFiltro]); // eslint-disable-line react-hooks/exhaustive-deps
  const filteredConcluidas = useMemo(() => filtrar(concluidas), [concluidas, term, clienteFiltro]); // eslint-disable-line react-hooks/exhaustive-deps

  // As ações devolvem se gravou: a fila só passa para a próxima (e conta como feita) quando deu certo.
  async function registerContactAttempt(taskId: string, responded: boolean): Promise<boolean> {
    setTaskBusyId(taskId);
    const { error } = await supabase.rpc("register_contact_attempt", { p_task_id: taskId, p_responded: responded });
    setTaskBusyId(null);
    if (error) {
      avisar(error.message || "Não foi possível registrar o contato. A tarefa continua na lista.", "erro");
      return false;
    }
    setPendentes((prev) => prev.filter((t) => t.id !== taskId));
    router.refresh();
    return true;
  }

  async function completeManualTask(taskId: string): Promise<boolean> {
    setTaskBusyId(taskId);
    const { error } = await supabase
      .from("tasks")
      .update({ status: "concluida", completed_at: new Date().toISOString() })
      .eq("id", taskId);
    setTaskBusyId(null);
    if (error) {
      avisar(error.message || "Não foi possível concluir a tarefa. Ela continua na lista.", "erro");
      return false;
    }
    setPendentes((prev) => prev.filter((t) => t.id !== taskId));
    router.refresh();
    return true;
  }

  async function adiarPara(taskId: string, data: string): Promise<boolean> {
    const { error } = await supabase.from("tasks").update({ due_date: data }).eq("id", taskId);
    if (error) {
      avisar(error.message || "Não foi possível adiar. A tarefa continua na fila.", "erro");
      return false;
    }
    setPendentes((prev) => prev.filter((t) => t.id !== taskId));
    router.refresh();
    return true;
  }

  async function adiarTarefa(taskId: string) {
    if (!adiarData) {
      setAdiarErro("Escolha a nova data.");
      return;
    }
    setTaskBusyId(taskId);
    setAdiarErro(null);
    const { error } = await supabase.from("tasks").update({ due_date: adiarData }).eq("id", taskId);
    setTaskBusyId(null);
    if (error) {
      setAdiarErro(error.message || "Não foi possível adiar. Tente novamente.");
      return;
    }
    setAdiarTaskId(null);
    setAdiarData("");
    router.refresh();
  }

  async function desfazerConclusao(taskId: string) {
    if (!(await confirmar({ titulo: "Desfazer a conclusão desta tarefa?", texto: "Ela volta para a lista de pendentes.", confirmar: "Desfazer" }))) return;
    setTaskBusyId(taskId);
    setDesfazerErro((prev) => {
      const { [taskId]: _omit, ...rest } = prev;
      return rest;
    });
    const { error } = await supabase.rpc("desfazer_conclusao_tarefa", { p_task_id: taskId });
    setTaskBusyId(null);
    if (error) {
      setDesfazerErro((prev) => ({ ...prev, [taskId]: error.message || "Não foi possível desfazer. Tente novamente." }));
      return;
    }
    setConcluidas((prev) => prev.filter((t) => t.id !== taskId));
    router.refresh();
  }

  const todayStr = hojeLocal();
  // Fila: o que é para hoje ou já passou, das mais antigas para as mais novas.
  const filaDeHoje = pendentes.filter((t) => t.due_date <= todayStr);

  return (
    <div className="space-y-6">
      <HeroTela
        etiqueta="Tarefas"
        rotulo="Para hoje e atrasadas"
        valor={filaDeHoje.length}
        apoio={`${pendentes.length} ${pendentes.length === 1 ? "tarefa pendente" : "tarefas pendentes"} no total`}
        tom={filaDeHoje.some((t) => t.due_date < todayStr) ? "alerta" : "ok"}
        chips={[
          { texto: `${filaDeHoje.filter((t) => t.due_date < todayStr).length} atrasadas`, icone: AlarmClock, tom: filaDeHoje.some((t) => t.due_date < todayStr) ? "ruim" : "neutro" },
          { texto: `${concluidas.length} concluídas`, icone: CheckCircle2, tom: "bom" },
        ]}
      />

      {filaDeHoje.length > 0 && (
        <button
          onClick={() => setFilaAberta(true)}
          className="w-full rounded-2xl bg-brand-gradient py-3 text-sm font-semibold text-white shadow-glow-teal sm:max-w-sm"
        >
          ⚡ Atacar a fila ({filaDeHoje.length} para hoje)
        </button>
      )}
      {filaAberta && (
        <ModoFila
          tarefas={filaDeHoje}
          valorTaxa={valorTaxa}
          onFeito={completeManualTask}
          onRespondeu={registerContactAttempt}
          onAdiar={adiarPara}
          onFechar={() => setFilaAberta(false)}
        />
      )}

      {clienteFiltro && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-teal-50 px-3 py-2 text-sm text-teal-800 ring-1 ring-teal-100">
          <span>
            Só as tarefas de <b>{nomeClienteFiltro}</b>
          </span>
          <button type="button" onClick={() => router.replace("/tarefas")} className="ml-auto rounded-full bg-white px-3 py-1 text-xs font-bold text-teal-700 ring-1 ring-teal-200">
            Ver todas
          </button>
        </div>
      )}

      <input
        placeholder="Buscar por título ou cliente..."
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="w-full rounded-xl border border-neutral-200 px-4 py-2.5 text-sm focus:outline-none focus:ring-1 focus:ring-brand-teal sm:max-w-sm"
      />

      <section>
        <h2 className="mb-2 text-sm font-semibold text-brand-blue">
          📋 Pendentes {filteredPendentes.length > 0 && `(${filteredPendentes.length})`}
        </h2>
        {filteredPendentes.length === 0 ? (
          <p className="text-sm text-neutral-400">
            {term ? "Nenhuma tarefa pendente bate com essa busca." : 'Nenhuma tarefa pendente. Use o botão "+" pra criar uma.'}
          </p>
        ) : (
          <div className="space-y-1.5">
            {filteredPendentes.map((task) => {
              const atrasada = task.due_date < todayStr;
              const busy = taskBusyId === task.id;
              const expanded = expandedTaskId === task.id;
              return (
                <div
                  key={task.id}
                  id={`task-${task.id}`}
                  className="overflow-hidden rounded-xl border border-brand-blue/20 bg-brand-blue/5"
                >
                  <div className="flex items-center">
                  <button
                    onClick={() => setExpandedTaskId((cur) => (cur === task.id ? null : task.id))}
                    className="flex min-w-0 flex-1 items-center justify-between gap-2 px-3 py-2.5 text-left"
                  >
                    <span className="text-xs">
                      <span className="font-medium text-neutral-900">{task.title}</span>
                      <span className="ml-1.5 text-neutral-500">{formatDate(task.due_date)}</span>
                      {atrasada && (
                        <span className="ml-1.5 rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-600">
                          Atrasada
                        </span>
                      )}
                      {task.client_name && task.client_id && (
                        <Link
                          href={`/clientes/${task.client_id}`}
                          onClick={(e) => e.stopPropagation()}
                          className="mt-0.5 block w-fit text-[10px] text-brand-blue underline underline-offset-2"
                        >
                          {task.client_name}
                        </Link>
                      )}
                    </span>
                    <span className="flex-shrink-0 text-[10px] text-neutral-400">{expanded ? "▲" : "▼"}</span>
                  </button>
                  {task.client_id && (
                    <MenuAtalhosCliente clienteId={task.client_id} nome={task.client_name} eventoId={task.event_id} className="mr-1 flex-shrink-0" />
                  )}
                  </div>
                  {expanded && (
                    <div className="border-t border-brand-blue/10 px-3 py-2">
                      {task.event_id && (
                        <Atalhos className="mb-2">
                          <Atalho href={linkEvento(task.event_id)} emoji="📅">Atendimento</Atalho>
                        </Atalhos>
                      )}
                      {/* Ação do tipo da tarefa: o aviso nunca leva a uma tela
                          sem a ação. WhatsApp com a mensagem pronta (a pessoa
                          lê antes de enviar) e, na taxa, a baixa direto aqui. */}
                      {(() => {
                        const mensagem = mensagemDaTarefa({
                          tipo: task.type,
                          name: task.client_name,
                          treatment: task.client_treatment,
                          displayName: task.client_display_name,
                          dataEvento: task.event_date,
                          especializacao: !!task.client_id && especializacao.has(task.client_id),
                          valorTaxa,
                          modelos: modelosMensagem,
                        });
                        const link = mensagem ? buildWhatsAppLink(task.client_whatsapp ?? null, mensagem) : null;
                        const taxaPendente = task.type === "cobranca_taxa" && task.event_id && task.event_taxa_status === "pendente";
                        if (!link && !taxaPendente) return null;
                        return (
                          <div className="mb-2 space-y-2">
                            {taxaPendente && <TaxaRecebidaBotao eventId={task.event_id as string} valor={valorTaxa} />}
                            {link && (
                              <a
                                href={link}
                                target="_blank"
                                rel="noopener noreferrer"
                                data-conversa-cliente={task.client_id ?? undefined}
                                data-conversa-nome={task.client_display_name || task.client_name || ""}
                                data-conversa-origem="tarefas"
                                className="block rounded-lg border border-brand-teal py-1.5 text-center text-xs font-medium text-brand-teal"
                              >
                                💬 Enviar no WhatsApp
                              </a>
                            )}
                          </div>
                        );
                      })()}
                      <div className="flex gap-2">
                        {task.type !== "contato_inicial" && task.type !== "followup" ? (
                          <button
                            disabled={busy}
                            onClick={() => completeManualTask(task.id)}
                            className="flex-1 rounded-lg bg-brand-teal/10 py-1.5 text-xs font-medium text-brand-teal disabled:opacity-50"
                          >
                            ✅ Concluir
                          </button>
                        ) : (
                          <>
                            <button
                              disabled={busy}
                              onClick={() => registerContactAttempt(task.id, true)}
                              className="flex-1 rounded-lg bg-brand-teal/10 py-1.5 text-xs font-medium text-brand-teal disabled:opacity-50"
                            >
                              ✅ Respondeu
                            </button>
                            <button
                              disabled={busy}
                              onClick={() => registerContactAttempt(task.id, false)}
                              className="flex-1 rounded-lg bg-amber-100 py-1.5 text-xs font-medium text-amber-700 disabled:opacity-50"
                            >
                              🔁 Sem resposta
                            </button>
                          </>
                        )}
                        {adiarTaskId !== task.id && (
                          <button
                            disabled={busy}
                            onClick={() => {
                              setAdiarTaskId(task.id);
                              setAdiarData(task.due_date);
                              setAdiarErro(null);
                            }}
                            className="rounded-lg border border-neutral-300 px-3 text-xs font-medium text-neutral-500 disabled:opacity-50"
                          >
                            📅 Adiar
                          </button>
                        )}
                      </div>

                      {adiarTaskId === task.id && (
                        <div className="mt-2 rounded-lg bg-neutral-50 p-2">
                          <label className="mb-1 block text-[11px] font-medium text-neutral-600">
                            Nova data
                          </label>
                          <input
                            type="date"
                            value={adiarData}
                            onChange={(e) => setAdiarData(e.target.value)}
                            className="w-full rounded-lg border border-neutral-300 px-2 py-1.5 text-xs"
                          />
                          {adiarErro && <p className="mt-1 text-[11px] text-red-600">{adiarErro}</p>}
                          <div className="mt-2 flex gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setAdiarTaskId(null);
                                setAdiarErro(null);
                              }}
                              className="flex-1 rounded-lg border border-neutral-300 py-1.5 text-xs font-medium text-neutral-600"
                            >
                              Desistir
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => adiarTarefa(task.id)}
                              className="flex-1 rounded-lg bg-neutral-900 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                            >
                              {busy ? "Salvando..." : "Confirmar nova data"}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-neutral-500">
          ✅ Concluídas {filteredConcluidas.length > 0 && `(últimas ${filteredConcluidas.length})`}
        </h2>
        {filteredConcluidas.length === 0 ? (
          <p className="text-sm text-neutral-400">
            {term ? "Nenhuma tarefa concluída bate com essa busca." : "Nenhuma tarefa concluída ainda."}
          </p>
        ) : (
          <div className="space-y-1.5">
            {filteredConcluidas.map((task) => {
              const expanded = expandedTaskId === task.id;
              const busy = taskBusyId === task.id;
              const erro = desfazerErro[task.id];
              return (
                <div
                  key={task.id}
                  id={`task-${task.id}`}
                  className="overflow-hidden rounded-xl bg-neutral-100/70"
                >
                  <div className="flex items-center">
                  <button
                    onClick={() => setExpandedTaskId((cur) => (cur === task.id ? null : task.id))}
                    className="flex min-w-0 flex-1 items-center justify-between gap-2 px-3 py-2 text-left text-xs"
                  >
                    <div>
                      <p className="font-medium text-neutral-500 line-through decoration-neutral-400">
                        {task.title}
                      </p>
                      {task.client_name && (
                        <p className="text-[10px] text-neutral-400">
                          <LinkCliente id={task.client_id}>{task.client_name}</LinkCliente>
                        </p>
                      )}
                    </div>
                    <span className="flex-shrink-0 text-[10px] text-neutral-400">
                      {task.completed_at ? formatDate(task.completed_at.slice(0, 10)) : ""}
                    </span>
                  </button>
                  {task.client_id && (
                    <MenuAtalhosCliente clienteId={task.client_id} nome={task.client_name} eventoId={task.event_id} className="mr-1 flex-shrink-0" />
                  )}
                  </div>
                  {expanded && (
                    <div className="border-t border-neutral-200 px-3 py-2">
                      <button
                        disabled={busy}
                        onClick={() => desfazerConclusao(task.id)}
                        className="w-full rounded-lg border border-neutral-300 py-1.5 text-xs font-medium text-neutral-600 disabled:opacity-50"
                      >
                        {busy ? "Desfazendo..." : "↩️ Desfazer conclusão (foi engano)"}
                      </button>
                      {erro && <p className="mt-1.5 text-[11px] text-red-600">{erro}</p>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
