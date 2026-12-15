"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Bell, LayoutGrid, List, Plus } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { formatCurrency, formatDate, buildWhatsAppLink } from "@/lib/format";
import { buildPedidoConfirmacaoMessage } from "@/lib/confirmacao";
import { useClientesEspecializacao } from "@/lib/usar-especializacao";
import { exportarTabela } from "@/lib/exportar-planilha";
import { barras, rankingPor, soGraficos } from "@/lib/graficos-exportacao";
import { mensagemDaTarefa } from "@/lib/tarefa-mensagem";
import { Atalho, LinkCliente } from "@/components/Atalhos";
import MenuAtalhosCliente from "@/components/MenuAtalhosCliente";
import { linkEvento } from "@/lib/atalhos";
import LeadCardModal from "./LeadCardModal";
import NovaTarefaModal from "./NovaTarefaModal";
import { origensParaTela, rotuloDaOrigem } from "./NovoLeadModal";
import { usePreferencias } from "@/lib/usar-preferencias";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";

import { hojeLocal } from "@/lib/period";
import { CLIENT_STAGES, type ClientStageKey } from "@/lib/funil-clientes";
import { avisar } from "@/components/Dialogos";
import HeroTela from "@/components/ui/HeroTela";
import { CalendarClock, MessageCircle, Sparkles } from "lucide-react";
export const STAGES = [
  { key: "lead", label: "Novo contato", dot: "bg-neutral-400" },
  { key: "contato", label: "Tentativa de contato", dot: "bg-brand-blue" },
  { key: "nutricao", label: "Nutrição", dot: "bg-amber-400" },
  // Saída do funil: lead sem perfil ou que não vai fechar. Fica guardado, sem tarefa.
  { key: "desqualificado", label: "Desqualificado", dot: "bg-red-400" },
  // Está respondendo no WhatsApp: conversa em andamento, antes de demonstrar interesse.
  { key: "em_contato", label: "Em contato", dot: "bg-emerald-500" },
  { key: "qualificado", label: "Interesse", dot: "bg-brand-lilac" },
  { key: "agendado", label: "Agendamento", dot: "bg-brand-pink" },
  { key: "cliente", label: "Cliente", dot: "bg-brand-teal" },
] as const;

export type StageKey = (typeof STAGES)[number]["key"];

// Funil de leads: termina em "Agendamento". Quem fecha uma locação vira
// cliente (is_client) e passa a aparecer só no funil de clientes.
export const LEAD_STAGES = STAGES.filter((s) => s.key !== "cliente");

type ColunaFunil = { key: string; label: string; dot: string };
type TarefaDoContato = { qtd: number; maisAntiga: string; tipos: string[] };

// Nome curto do tipo de tarefa, para o selo do card.
const TIPO_TAREFA: Record<string, string> = {
  contato_inicial: "Primeiro contato",
  followup: "Follow-up",
  manual: "Tarefa",
  recontato: "Chamar de volta",
  confirmacao: "Confirmar reserva",
  pos_locacao: "Pós-locação",
  cobranca_taxa: "Cobrar taxa",
};
type Aba = "leads" | "clientes";

export interface TagOption {
  id: string;
  name: string;
  color: string;
}

export interface LeadRow {
  id: string;
  name: string;
  city: string | null;
  address: string | null;
  whatsapp: string | null;
  stage: StageKey;
  is_client?: boolean;
  // Etapa calculada do funil de clientes (null para quem ainda é lead).
  clientStage?: ClientStageKey | null;
  ultimaLocacao?: string | null;
  data_evento: string | null;
  tags: TagOption[];
  origem: string | null;
  // Quem indicou (etiqueta "Indicação · <nome>" que abre a ficha dela).
  indicado_por?: string | null;
  indicadorNome?: string | null;
  notes: string | null;
  parceiro?: boolean;
  isento_taxa?: boolean;
  treatment?: string | null;
  display_name?: string | null;
  taxasPendentes: number;
  taxasVencidas?: number;
  taxasPagas: number;
  valorPendente: number;
  nextEvent: {
    id: string;
    date_start: string;
    confirmed: boolean;
    confirmation_message_sent_at: string | null;
  } | null;
}

export interface TaskRow {
  id: string;
  client_id: string | null;
  client_name: string | null;
  type: "contato_inicial" | "followup" | "manual" | "recontato" | "confirmacao" | "pos_locacao" | "cobranca_taxa";
  follow_up_number: number | null;
  title: string;
  due_date: string;
}

const DIAS_SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
function diaDaSemana(iso: string) {
  return DIAS_SEMANA[new Date(`${iso.slice(0, 10)}T12:00:00`).getDay()];
}

function formatDiaMes(iso: string) {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function openInNewTab(url: string) {
  const opened = window.open(url, "_blank", "noopener,noreferrer");
  if (!opened) window.location.href = url;
}

export default function FunilClient({
  initialClients,
  allTags,
  initialTasks,
}: {
  initialClients: LeadRow[];
  allTags: TagOption[];
  initialTasks: TaskRow[];
}) {
  const router = useRouter();
  const supabase = createClient();
  const preferencias = usePreferencias();
  const origens = origensParaTela(preferencias.listas.origens);
  // Textos de Configurações > Mensagens (confirmação e tarefas).
  const modelosMensagem = preferencias.mensagens;
  const especializacao = useClientesEspecializacao();
  const [leads, setLeads] = useState(initialClients);
  const [tasks, setTasks] = useState(initialTasks);
  const [selected, setSelected] = useState<LeadRow | null>(null);
  const [aba, setAba] = useState<Aba>("leads");
  const [search, setSearch] = useState("");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [origemFilter, setOrigemFilter] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [taskBusyId, setTaskBusyId] = useState<string | null>(null);
  const [confirmAlertOpen, setConfirmAlertOpen] = useState(false);
  const [tasksAlertOpen, setTasksAlertOpen] = useState(false);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [novaTarefaOpen, setNovaTarefaOpen] = useState(false);
  const [pedidoLead, setPedidoLead] = useState<LeadRow | null>(null);
  const [pedidoMessage, setPedidoMessage] = useState("");
  const [pedidoCadastroIncompleto, setPedidoCadastroIncompleto] = useState(false);
  const [pedidoEnviando, setPedidoEnviando] = useState(false);
  // Celular abre em lista (abas de etapa); computador abre no quadro. A
  // escolha fica guardada neste aparelho.
  const [visao, setVisao] = useState<"lista" | "quadro">("lista");
  const [etapaLista, setEtapaLista] = useState<Record<Aba, string | null>>({ leads: null, clientes: null });
  const [moverLead, setMoverLead] = useState<LeadRow | null>(null);
  const [avisoMovido, setAvisoMovido] = useState<string | null>(null);
  // Card da lista com as tarefas abertas (toque no selo "N tarefas").
  const [tarefasAbertas, setTarefasAbertas] = useState<string | null>(null);

  useEffect(() => {
    let salva: string | null = null;
    try {
      salva = localStorage.getItem("harmonize-funil-visao");
    } catch {
      // sem armazenamento: segue o padrão da tela
    }
    if (salva === "lista" || salva === "quadro") setVisao(salva);
    else setVisao(window.matchMedia("(min-width: 640px)").matches ? "quadro" : "lista");
  }, []);

  function trocarVisao(v: "lista" | "quadro") {
    setVisao(v);
    try {
      localStorage.setItem("harmonize-funil-visao", v);
    } catch {
      // sem armazenamento: vale só nesta visita
    }
  }

  useEffect(() => {
    setLeads(initialClients);
  }, [initialClients]);

  useEffect(() => {
    setTasks(initialTasks);
  }, [initialTasks]);

  async function registerContactAttempt(taskId: string, responded: boolean) {
    setTaskBusyId(taskId);
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
    const { error } = await supabase.rpc("register_contact_attempt", {
      p_task_id: taskId,
      p_responded: responded,
    });
    setTaskBusyId(null);
    if (error) {
      avisar(error.message || "Não foi possível registrar o contato. A tarefa continua na lista.", "erro");
    }
    router.refresh();
  }

  async function completeManualTask(taskId: string) {
    setTaskBusyId(taskId);
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
    const { error } = await supabase
      .from("tasks")
      .update({ status: "concluida", completed_at: new Date().toISOString() })
      .eq("id", taskId);
    setTaskBusyId(null);
    if (error) {
      avisar(error.message || "Não foi possível concluir a tarefa. Ela continua na lista.", "erro");
    }
    router.refresh();
  }

  function handleTaskCreated() {
    setNovaTarefaOpen(false);
    router.refresh();
  }

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } })
  );

  const totalLeads = useMemo(() => leads.filter((l) => !l.is_client).length, [leads]);
  const totalClientes = leads.length - totalLeads;
  const colunas: readonly ColunaFunil[] = aba === "leads" ? LEAD_STAGES : CLIENT_STAGES;
  const etapaDe = (c: LeadRow): string => (c.is_client ? c.clientStage ?? "reativar" : c.stage);
  const rotuloEtapa = (c: LeadRow) =>
    (c.is_client ? CLIENT_STAGES : STAGES).find((s) => s.key === etapaDe(c))?.label ?? etapaDe(c);

  const filtered = useMemo(() => {
    const term = search.toLowerCase();
    return leads.filter(
      (c) =>
        (aba === "clientes" ? !!c.is_client : !c.is_client) &&
        (c.name.toLowerCase().includes(term) || (c.city ?? "").toLowerCase().includes(term)) &&
        (!tagFilter || c.tags.some((t) => t.id === tagFilter)) &&
        (!origemFilter || c.origem === origemFilter)
    );
  }, [leads, aba, search, tagFilter, origemFilter]);

  const origemLabel = (valor: string | null) => rotuloDaOrigem(origens, valor);

  function baixarCsv() {
    exportarTabela(
      filtered,
      [
        { titulo: "Nome", valor: (c) => c.name },
        { titulo: "Cidade", valor: (c) => c.city ?? "" },
        { titulo: "Etapa", valor: (c) => rotuloEtapa(c) },
        { titulo: "Origem", valor: (c) => origemLabel(c.origem) },
        { titulo: "Tags", valor: (c) => c.tags.map((t) => t.name).join(", ") },
        { titulo: "Próximo evento", valor: (c) => (c.nextEvent ? formatDate(c.nextEvent.date_start) : ""), tipo: "data" },
        { titulo: "Taxas pendentes", valor: (c) => c.taxasPendentes, tipo: "inteiro", total: true },
        { titulo: "Em aberto", valor: (c) => c.valorPendente, tipo: "moeda", total: true },
      ],
      aba === "clientes" ? "funil-clientes" : "funil-leads",
      undefined,
      {
        titulo: aba === "clientes" ? "Funil de clientes" : "Funil de leads",
        graficos: soGraficos([
          barras("Contatos por etapa", rankingPor(filtered, (c) => rotuloEtapa(c), () => 1, 12), { serie: "Contatos", formato: "inteiro", cor: "#1F9E97" }),
          barras("De onde vieram", rankingPor(filtered, (c) => origemLabel(c.origem)), { serie: "Contatos", formato: "inteiro" }),
        ]),
      }
    );
  }

  // Tarefas pendentes agrupadas por contato: quantas são e a data da mais
  // antiga. Alimenta o sino de cada etapa e a ordem dos cards. Vem de
  // `tasks`, que perde a tarefa assim que ela é concluída, então o sino e
  // a posição do card se atualizam na hora.
  const tarefasPorContato = useMemo(() => {
    const m = new Map<string, TarefaDoContato>();
    for (const t of tasks) {
      if (!t.client_id) continue;
      const cur = m.get(t.client_id);
      const tipo = TIPO_TAREFA[t.type] ?? "Tarefa";
      if (!cur) m.set(t.client_id, { qtd: 1, maisAntiga: t.due_date, tipos: [tipo] });
      else {
        cur.qtd += 1;
        if (t.due_date < cur.maisAntiga) cur.maisAntiga = t.due_date;
        if (!cur.tipos.includes(tipo)) cur.tipos.push(tipo);
      }
    }
    return m;
  }, [tasks]);

  // Cada etapa com seus contatos já ordenados e o sino de tarefas. Serve ao
  // quadro e à lista.
  const porEtapa = useMemo(() => {
    const hoje = hojeLocal();
    return colunas.map((stage) => {
      const stageLeads = filtered
        .filter((c) => etapaDe(c) === stage.key)
        .sort((a, b) => {
          // Agendado: o atendimento mais próximo no topo (19/10 antes de
          // 20/10), sem olhar tarefa; quem não tem data desce.
          if (stage.key === "agendado") {
            const da = a.nextEvent?.date_start ?? a.data_evento;
            const db = b.nextEvent?.date_start ?? b.data_evento;
            if (da !== db) {
              if (!da) return 1;
              if (!db) return -1;
              return da.localeCompare(db);
            }
          }
          // Primeiro a tarefa pendente mais antiga (a mais atrasada
          // no topo); quem concluiu as tarefas, ou não tem nenhuma,
          // desce. Empate ou ausência de tarefa cai na regra abaixo.
          const ta = tarefasPorContato.get(a.id);
          const tb = tarefasPorContato.get(b.id);
          if (ta && !tb) return -1;
          if (!ta && tb) return 1;
          if (ta && tb && ta.maisAntiga !== tb.maisAntiga) return ta.maisAntiga.localeCompare(tb.maisAntiga);
          // Quem tem data de agendamento vem antes de quem não tem, e
          // entre os que têm, o mais próximo (menor data) vem primeiro.
          // Usa nextEvent (reserva já no calendário) e, na falta dela,
          // cai para data_evento (data só prevista, ainda sem reserva).
          const dataA = a.nextEvent?.date_start ?? a.data_evento;
          const dataB = b.nextEvent?.date_start ?? b.data_evento;
          if (!dataA && !dataB) return 0;
          if (!dataA) return 1;
          if (!dataB) return -1;
          return dataA.localeCompare(dataB);
        });
      // Sino da etapa: tarefas pendentes dos contatos que estão nela
      // agora (sem considerar a busca e os filtros de tela).
      let sinoTotal = 0;
      let sinoAtrasadas = 0;
      for (const c of leads) {
        if (!!c.is_client !== (aba === "clientes") || etapaDe(c) !== stage.key) continue;
        const t = tarefasPorContato.get(c.id);
        if (!t) continue;
        sinoTotal += t.qtd;
        if (t.maisAntiga < hoje) sinoAtrasadas += 1;
      }
      return { stage, leads: stageLeads, sinoTotal, sinoAtrasadas };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colunas, filtered, tarefasPorContato, leads, aba]);

  // Etapa aberta na lista: a escolhida, ou a primeira que tem alguém.
  const etapaAberta =
    etapaLista[aba] ?? porEtapa.find((e) => e.leads.length > 0)?.stage.key ?? colunas[0].key;
  const listaAberta = porEtapa.find((e) => e.stage.key === etapaAberta) ?? porEtapa[0];

  async function moverPelaLista(lead: LeadRow, novaEtapa: StageKey) {
    setMoverLead(null);
    if (lead.stage === novaEtapa) return;
    if (!(await moveToStage(lead.id, novaEtapa))) return;
    const rotulo = STAGES.find((s) => s.key === novaEtapa)?.label ?? novaEtapa;
    setAvisoMovido(`${lead.name} foi para ${rotulo}.`);
    window.setTimeout(() => setAvisoMovido(null), 2500);
  }

  const activeLead = activeId ? leads.find((l) => l.id === activeId) ?? null : null;

  const pendingConfirmationLeads = useMemo(
    () => leads.filter((l) => l.nextEvent && !l.nextEvent.confirmed),
    [leads]
  );

  async function moveToStage(leadId: string, newStage: StageKey): Promise<boolean> {
    const etapaAnterior = leads.find((l) => l.id === leadId)?.stage;
    setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, stage: newStage } : l)));
    const { error } = await supabase.from("clients").update({ stage: newStage }).eq("id", leadId);
    if (error) {
      if (etapaAnterior) {
        setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, stage: etapaAnterior } : l)));
      }
      avisar(error.message || "Não foi possível mover o card. Ele voltou para a etapa anterior.", "erro");
    }
    router.refresh();
    return !error;
  }

  async function avancarEtapa(lead: LeadRow) {
    // "Desqualificado" é saída do funil, não um passo adiante: o botão de
    // avançar pula essa etapa (de Nutrição vai direto para Em contato).
    const caminho = LEAD_STAGES.filter((s) => s.key !== "desqualificado" || lead.stage === "desqualificado");
    const idx = caminho.findIndex((s) => s.key === lead.stage);
    if (idx === -1 || idx === caminho.length - 1) return;
    moveToStage(lead.id, caminho[idx + 1].key);
  }

  async function toggleConfirmed(lead: LeadRow) {
    if (!lead.nextEvent) return;
    const { error } = await supabase.rpc("confirmar_agendamento", {
      p_event_id: lead.nextEvent.id,
      p_confirmado: !lead.nextEvent.confirmed,
    });
    if (error) {
      avisar("Não foi possível atualizar a confirmação. Tente novamente.", "erro");
      return;
    }
    router.refresh();
  }

  function handlePedirConfirmacao(lead: LeadRow) {
    if (!lead.nextEvent) return;
    const { message, cadastroIncompleto } = buildPedidoConfirmacaoMessage({
      name: lead.name,
      treatment: lead.treatment,
      displayName: lead.display_name,
      dateStart: lead.nextEvent.date_start,
      modelos: modelosMensagem,
      especializacao: especializacao.has(lead.id),
    });
    setPedidoLead(lead);
    setPedidoMessage(message);
    setPedidoCadastroIncompleto(cadastroIncompleto);
  }

  async function confirmarEnvioPedido() {
    if (!pedidoLead?.nextEvent) return;
    const link = buildWhatsAppLink(pedidoLead.whatsapp, pedidoMessage);
    if (!link) {
      avisar("Este cliente não tem WhatsApp cadastrado.", "erro");
      return;
    }
    setPedidoEnviando(true);
    const { error } = await supabase.rpc("registrar_pedido_confirmacao", {
      p_event_id: pedidoLead.nextEvent.id,
    });
    setPedidoEnviando(false);
    if (error) {
      avisar("Não foi possível registrar o envio. Tente novamente.", "erro");
      return;
    }
    openInNewTab(link);
    setPedidoLead(null);
    router.refresh();
  }

  function handleDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id));
  }

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    setActiveId(null);
    if (!over) return;
    const lead = leads.find((l) => l.id === active.id);
    const newStage = over.id as StageKey;
    // Só lead muda de etapa na mão; a etapa do cliente é automática.
    if (lead && !lead.is_client && LEAD_STAGES.some((s) => s.key === newStage) && lead.stage !== newStage) {
      moveToStage(lead.id, newStage);
    }
  }

  return (
    <div className="space-y-4">
      <HeroTela
        etiqueta="Funil de vendas"
        rotulo="Leads em andamento"
        valor={leads.filter((l) => !l.is_client && l.stage !== "desqualificado").length}
        apoio={`${totalClientes} ${totalClientes === 1 ? "cliente" : "clientes"} no funil de clientes`}
        chips={[
          { texto: `${leads.filter((l) => !l.is_client && l.stage === "em_contato").length} em contato`, icone: MessageCircle },
          { texto: `${leads.filter((l) => !l.is_client && l.stage === "qualificado").length} com interesse`, icone: Sparkles },
          { texto: `${leads.filter((l) => !l.is_client && l.stage === "agendado").length} agendando`, icone: CalendarClock, tom: "bom" },
        ]}
      />

      <div className="flex gap-1 rounded-xl bg-neutral-100 p-1 sm:w-fit">
        {(
          [
            { key: "leads", label: "Leads", total: totalLeads },
            { key: "clientes", label: "Clientes", total: totalClientes },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setAba(t.key)}
            className={`flex-1 rounded-lg px-4 py-2 text-sm font-medium transition sm:flex-none ${
              aba === t.key
                ? "bg-white text-neutral-900 shadow-sm"
                : "text-neutral-500"
            }`}
          >
            {t.label} <span className="ml-1 text-xs text-neutral-400">{t.total}</span>
          </button>
        ))}
      </div>

      <div className="sticky top-14 z-20 -mx-4 space-y-2 bg-neutral-50 px-4 pb-2 pt-2 md:static md:mx-0 md:space-y-4 md:bg-transparent md:px-0 md:pb-0 md:pt-0">
        {pendingConfirmationLeads.length > 0 && (
          <div className="overflow-hidden rounded-2xl border border-amber-200 bg-amber-50 shadow-lg md:shadow-none">
            <button
              onClick={() => setConfirmAlertOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-2 p-3 text-left text-sm text-amber-800"
            >
              <span>
                ⚠️ {pendingConfirmationLeads.length}{" "}
                {pendingConfirmationLeads.length === 1
                  ? "evento de agenda precisa"
                  : "eventos de agenda precisam"}{" "}
                de confirmação
              </span>
              <span className="text-xs">{confirmAlertOpen ? "▲" : "▼"}</span>
            </button>
            {confirmAlertOpen && (
              <div className="max-h-[45vh] space-y-1.5 overflow-y-auto border-t border-amber-200/60 p-3 pt-2 md:max-h-none md:overflow-visible">
                {pendingConfirmationLeads.map((lead) => (
                  <div
                    key={lead.id}
                    className="rounded-xl bg-white/70 px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-medium text-neutral-900">
                          <LinkCliente id={lead.id}>{lead.name}</LinkCliente>
                        </p>
                        <Link
                          href={linkEvento(lead.nextEvent!.id)}
                          className="text-[11px] text-neutral-500 underline decoration-dotted underline-offset-2"
                        >
                          📅 {formatDate(lead.nextEvent!.date_start)}
                        </Link>
                        <p className="text-[10px] text-neutral-400">
                          {lead.nextEvent!.confirmation_message_sent_at
                            ? `✓ mensagem enviada em ${formatDiaMes(lead.nextEvent!.confirmation_message_sent_at)}`
                            : "sem pedido de confirmação enviado ainda"}
                        </p>
                      </div>
                      <button
                        onClick={() => toggleConfirmed(lead)}
                        className="flex-shrink-0 rounded-lg bg-brand-teal/10 px-2.5 py-1.5 text-xs font-medium text-brand-teal"
                      >
                        Confirmar
                      </button>
                    </div>
                    <button
                      onClick={() => handlePedirConfirmacao(lead)}
                      className="mt-1.5 w-full rounded-lg border border-brand-teal/40 py-1 text-[11px] font-medium text-brand-teal hover:bg-brand-teal/5"
                    >
                      💬 Pedir confirmação no WhatsApp
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="overflow-hidden rounded-2xl border border-brand-blue/30 bg-brand-blue/5 shadow-lg md:shadow-none">
          <div className="flex items-center justify-between gap-2 p-3 text-sm text-brand-blue">
            {tasks.length > 0 ? (
              <button
                onClick={() => setTasksAlertOpen((v) => !v)}
                className="flex flex-1 items-center justify-between gap-2 text-left"
              >
                <span>
                  📋 {tasks.length} {tasks.length === 1 ? "tarefa pendente" : "tarefas pendentes"}
                </span>
                <span className="text-xs">{tasksAlertOpen ? "▲" : "▼"}</span>
              </button>
            ) : (
              <span className="flex-1">📋 Nenhuma tarefa pendente</span>
            )}
            <button
              type="button"
              onClick={() => setNovaTarefaOpen(true)}
              aria-label="Nova tarefa"
              className="flex-shrink-0 rounded-full bg-brand-blue/10 p-1.5 text-brand-blue"
            >
              <Plus size={14} strokeWidth={2.5} />
            </button>
          </div>
          {tasksAlertOpen && tasks.length > 0 && (
            <div className="max-h-[45vh] space-y-1.5 overflow-y-auto border-t border-brand-blue/20 p-3 pt-2 md:max-h-none md:overflow-visible">
              {tasks.map((task) => {
                const atrasada = task.due_date < hojeLocal();
                const busy = taskBusyId === task.id;
                const expanded = expandedTaskId === task.id;
                return (
                  <div key={task.id} className="overflow-hidden rounded-xl bg-white/80">
                    <button
                      onClick={() => setExpandedTaskId((cur) => (cur === task.id ? null : task.id))}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left"
                    >
                      <span className="text-xs">
                        <span className="font-medium text-neutral-900">{task.title}</span>
                        <span className="ml-1.5 text-neutral-500">
                          {formatDate(task.due_date)}
                        </span>
                        {atrasada && (
                          <span className="ml-1.5 rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-600">
                            Atrasada
                          </span>
                        )}
                        {task.client_name && (
                          <span className="mt-0.5 block text-[10px] text-neutral-400">
                            <LinkCliente id={task.client_id}>{task.client_name}</LinkCliente>
                          </span>
                        )}
                      </span>
                      <span className="flex-shrink-0 text-[10px] text-neutral-400">{expanded ? "▲" : "▼"}</span>
                    </button>
                    {expanded && (
                      <div className="flex gap-2 border-t border-neutral-100 px-3 py-2">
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
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          placeholder="Buscar por nome ou cidade..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full rounded-xl border border-neutral-200 px-4 py-2.5 text-sm focus:outline-none focus:ring-1 focus:ring-brand-teal sm:max-w-sm"
        />
        <select
          value={origemFilter ?? ""}
          onChange={(e) => setOrigemFilter(e.target.value || null)}
          className="rounded-lg border border-neutral-300 bg-white px-2.5 py-2 text-xs text-neutral-600"
        >
          <option value="">Todas as origens</option>
          {origens.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={baixarCsv}
          disabled={filtered.length === 0}
          className="ml-auto rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-600 disabled:opacity-50"
        >
          Exportar planilha
        </button>
      </div>

      {allTags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {allTags.map((t) => (
            <button
              key={t.id}
              onClick={() => setTagFilter((cur) => (cur === t.id ? null : t.id))}
              className="rounded-full px-2.5 py-1 text-[11px] font-medium transition"
              style={
                tagFilter === t.id
                  ? { backgroundColor: t.color, color: "#fff" }
                  : { backgroundColor: `${t.color}1A`, color: t.color }
              }
            >
              {t.name}
            </button>
          ))}
        </div>
      )}

      {(search.trim() || tagFilter || origemFilter) && (
        <p className="text-xs text-neutral-400">
          Mostrando {filtered.length} de {aba === "clientes" ? totalClientes : totalLeads}{" "}
          {aba === "clientes" ? "clientes" : "leads"} com esse filtro.
        </p>
      )}

      <div className="flex gap-1 rounded-xl bg-neutral-100 p-1 w-fit">
        {(
          [
            { key: "lista", label: "Lista", Icone: List },
            { key: "quadro", label: "Quadro", Icone: LayoutGrid },
          ] as const
        ).map(({ key, label, Icone }) => (
          <button
            key={key}
            type="button"
            onClick={() => trocarVisao(key)}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              visao === key
                ? "bg-white text-neutral-900 shadow-sm"
                : "text-neutral-500"
            }`}
          >
            <Icone size={14} />
            {label}
          </button>
        ))}
      </div>

      {aba === "leads" ? (
        <p className="text-xs text-neutral-400">
          {visao === "lista" ? (
            <>Toque numa etapa para ver quem está nela. Para mudar alguém de etapa, use &quot;Mover&quot; ou &quot;Avançar →&quot; no card.</>
          ) : (
            <>Arraste os cards entre as colunas, ou use o botão &quot;Avançar →&quot; em cada um.</>
          )}{" "}
          Ao fechar a locação, o lead passa sozinho para a aba Clientes; quem já é cliente antigo pode ser movido
          pelo botão dentro do card.
        </p>
      ) : (
        <p className="text-xs text-neutral-400">
          As etapas dos clientes mudam sozinhas: reserva com taxa pendente fica em Pré-reserva, com taxa paga ou
          isenta vai para Agendamento, locação concluída fica em Cliente e, depois do prazo sem nova locação, cai
          em Reativar.
        </p>
      )}

      {visao === "lista" ? (
        <div className="space-y-3">
          <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
            {porEtapa.map(({ stage, leads: doEtapa, sinoAtrasadas }) => {
              const ativa = stage.key === listaAberta.stage.key;
              return (
                <button
                  key={stage.key}
                  type="button"
                  onClick={() => setEtapaLista((e) => ({ ...e, [aba]: stage.key }))}
                  className={`flex flex-shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    ativa
                      ? "border-brand-teal bg-brand-teal text-white"
                      : "border-neutral-200 bg-white text-neutral-600"
                  }`}
                >
                  <span className={`h-2 w-2 rounded-full ${stage.dot}`} />
                  {stage.label}
                  <span className={ativa ? "text-white/80" : "text-neutral-400"}>{doEtapa.length}</span>
                  {sinoAtrasadas > 0 && <span className="h-1.5 w-1.5 rounded-full bg-red-500" title="Tem contato atrasado" />}
                </button>
              );
            })}
          </div>

          {avisoMovido && <p className="text-xs font-medium text-brand-teal">{avisoMovido}</p>}

          <div className="space-y-2">
            {listaAberta.leads.map((lead) => (
              <div
                key={lead.id}
                onClick={() => setSelected(lead)}
                className="cursor-pointer rounded-xl border border-white/60 bg-white/70 p-3 shadow-sm backdrop-blur-xl transition hover:border-brand-teal"
              >
                <LeadCardContent
                  lead={lead}
                  stage={listaAberta.stage}
                  tarefa={tarefasPorContato.get(lead.id) ?? null}
                  onToggleConfirmed={() => toggleConfirmed(lead)}
                  onAvancar={() => avancarEtapa(lead)}
                  onMover={aba === "leads" ? () => setMoverLead(lead) : undefined}
                  onTarefas={() => setTarefasAbertas((cur) => (cur === lead.id ? null : lead.id))}
                  tarefasAbertas={tarefasAbertas === lead.id}
                />
                {tarefasAbertas === lead.id && (
                  <div className="mt-2 space-y-2 border-t border-neutral-100 pt-2" onClick={(e) => e.stopPropagation()}>
                    {tasks
                      .filter((t) => t.client_id === lead.id)
                      .sort((a, b) => a.due_date.localeCompare(b.due_date))
                      .map((task) => {
                        const busy = taskBusyId === task.id;
                        const mensagem = mensagemDaTarefa({
                          tipo: task.type,
                          name: lead.name,
                          treatment: lead.treatment,
                          displayName: lead.display_name,
                          dataEvento: lead.nextEvent?.date_start ?? null,
                          modelos: modelosMensagem,
                          especializacao: especializacao.has(lead.id),
                        });
                        const link = mensagem ? buildWhatsAppLink(lead.whatsapp, mensagem) : null;
                        const deFunil = task.type === "contato_inicial" || task.type === "followup";
                        return (
                          <div key={task.id} className="rounded-lg bg-neutral-50 p-2">
                            <p className="text-xs font-medium text-neutral-800">
                              {task.title}
                              <span className="ml-1.5 font-normal text-neutral-500">{formatDate(task.due_date)}</span>
                              {task.due_date < hojeLocal() && (
                                <span className="ml-1.5 text-[10px] font-medium text-red-600">atrasada</span>
                              )}
                            </p>
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {link && (
                                <a
                                  href={link}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  data-conversa-cliente={lead.id}
                                  data-conversa-nome={lead.display_name || lead.name}
                                  data-conversa-origem="funil"
                                  className="rounded-lg border border-brand-teal px-2.5 py-1 text-[11px] font-medium text-brand-teal"
                                >
                                  💬 WhatsApp
                                </a>
                              )}
                              {deFunil ? (
                                <>
                                  <button
                                    disabled={busy}
                                    onClick={() => registerContactAttempt(task.id, true)}
                                    className="rounded-lg bg-brand-teal/10 px-2.5 py-1 text-[11px] font-medium text-brand-teal disabled:opacity-50"
                                  >
                                    ✅ Respondeu
                                  </button>
                                  <button
                                    disabled={busy}
                                    onClick={() => registerContactAttempt(task.id, false)}
                                    className="rounded-lg bg-amber-100 px-2.5 py-1 text-[11px] font-medium text-amber-700 disabled:opacity-50"
                                  >
                                    🔁 Sem resposta
                                  </button>
                                </>
                              ) : (
                                <button
                                  disabled={busy}
                                  onClick={() => completeManualTask(task.id)}
                                  className="rounded-lg bg-brand-teal/10 px-2.5 py-1 text-[11px] font-medium text-brand-teal disabled:opacity-50"
                                >
                                  ✅ Concluir
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>
            ))}
            {listaAberta.leads.length === 0 && (
              <p className="py-6 text-center text-sm text-neutral-400">Ninguém nesta etapa.</p>
            )}
          </div>
        </div>
      ) : (
      <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
        <div
          className={`flex gap-3 overflow-x-auto pb-4 -mx-4 px-4 sm:mx-0 sm:px-0 sm:snap-none ${
            activeId ? "" : "snap-x snap-proximity"
          }`}
        >
          {porEtapa.map(({ stage, leads: stageLeads, sinoTotal, sinoAtrasadas }) => {
            return (
              <FunilColumn
                key={stage.key}
                stage={stage}
                count={stageLeads.length}
                droppable={aba === "leads"}
                sinoTotal={sinoTotal}
                sinoAtrasadas={sinoAtrasadas}
              >
                {stageLeads.map((lead) => (
                  <LeadCard
                    key={lead.id}
                    lead={lead}
                    stage={stage}
                    isDragging={activeId === lead.id}
                    arrastavel={aba === "leads"}
                    tarefa={tarefasPorContato.get(lead.id) ?? null}
                    onOpen={() => setSelected(lead)}
                    onToggleConfirmed={() => toggleConfirmed(lead)}
                    onAvancar={() => avancarEtapa(lead)}
                  />
                ))}
                {stageLeads.length === 0 && (
                  <p className="px-1 py-4 text-center text-xs text-neutral-400">Vazio</p>
                )}
              </FunilColumn>
            );
          })}
        </div>

        <DragOverlay>
          {activeLead ? (
            <LeadCardContent
              lead={activeLead}
              stage={STAGES.find((s) => s.key === activeLead.stage) ?? STAGES[0]}
              floating
            />
          ) : null}
        </DragOverlay>
      </DndContext>
      )}

      {moverLead && (
        <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setMoverLead(null)}>
          <div
            className="w-full max-w-md rounded-t-2xl bg-white p-5 shadow-2xl sm:rounded-3xl"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-sm font-semibold text-neutral-900">Mover {moverLead.name}</p>
            <p className="mb-3 text-xs text-neutral-500">Escolha a nova etapa.</p>
            <div className="space-y-1.5">
              {LEAD_STAGES.map((st) => (
                <button
                  key={st.key}
                  type="button"
                  onClick={() => moverPelaLista(moverLead, st.key)}
                  className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-sm ${
                    st.key === moverLead.stage
                      ? "border-brand-teal bg-brand-teal/10 font-medium text-brand-teal"
                      : "border-neutral-200 text-neutral-700"
                  }`}
                >
                  <span className={`h-2 w-2 rounded-full ${st.dot}`} />
                  {st.label}
                  {st.key === moverLead.stage && <span className="ml-auto text-xs">etapa atual</span>}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setMoverLead(null)}
              className="mt-3 w-full rounded-xl border border-neutral-300 py-2.5 text-sm font-medium text-neutral-600"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {novaTarefaOpen && (
        <NovaTarefaModal leads={leads} onClose={() => setNovaTarefaOpen(false)} onCreated={handleTaskCreated} />
      )}
      {selected && (
        <LeadCardModal
          lead={selected}
          allTags={allTags}
          onClose={() => setSelected(null)}
          onSaved={() => {
            setSelected(null);
            router.refresh();
          }}
        />
      )}

      {pedidoLead && (
        <div
          className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center"
          onClick={() => setPedidoLead(null)}
        >
          <div
            className="w-full max-w-md rounded-t-2xl bg-white/95 p-5 shadow-2xl backdrop-blur-2xl sm:rounded-3xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="mb-1 text-lg font-semibold text-neutral-900">
              Pedir confirmação no WhatsApp
            </h2>
            <p className="mb-3 text-xs text-neutral-500">
              {pedidoLead.name} · {pedidoLead.nextEvent ? formatDate(pedidoLead.nextEvent.date_start) : ""}
            </p>

            {pedidoCadastroIncompleto && (
              <p className="mb-3 rounded-lg bg-amber-100 px-3 py-2 text-xs text-amber-700">
                ⚠️ Não consegui tirar o nome deste cliente do cadastro, então a saudação vai genérica. Ajuste o
                texto abaixo antes de enviar, se quiser.
              </p>
            )}

            <textarea
              value={pedidoMessage}
              onChange={(e) => setPedidoMessage(e.target.value)}
              rows={4}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            />
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => setPedidoLead(null)}
                className="flex-1 rounded-xl border border-neutral-300 py-2.5 text-sm font-medium text-neutral-600"
              >
                Agora não
              </button>
              <button
                type="button"
                disabled={pedidoEnviando}
                onClick={confirmarEnvioPedido}
                className="flex-1 rounded-xl bg-brand-gradient py-2.5 text-center text-sm font-medium text-white shadow-glow-teal transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60"
              >
                {pedidoEnviando ? "Enviando..." : "Enviar no WhatsApp"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function FunilColumn({
  stage,
  count,
  droppable,
  sinoTotal,
  sinoAtrasadas,
  children,
}: {
  stage: ColunaFunil;
  count: number;
  droppable: boolean;
  sinoTotal: number;
  sinoAtrasadas: number;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.key, disabled: !droppable });

  return (
    <div
      ref={setNodeRef}
      className={`w-[82vw] max-w-[340px] flex-shrink-0 snap-start rounded-2xl p-3 transition sm:w-64 sm:max-w-none sm:snap-align-none ${
        isOver ? "bg-brand-teal/10 ring-2 ring-brand-teal/40" : "bg-neutral-100"
      }`}
    >
      <div className="mb-3 flex items-center gap-2 px-1">
        <span className={`h-2 w-2 rounded-full ${stage.dot}`} />
        <p className="text-sm font-semibold text-neutral-700">{stage.label}</p>
        <span
          title={
            sinoTotal === 0
              ? "Nenhuma tarefa pendente nesta etapa"
              : `${sinoTotal} ${sinoTotal === 1 ? "tarefa pendente" : "tarefas pendentes"} nesta etapa` +
                (sinoAtrasadas > 0 ? `, ${sinoAtrasadas} ${sinoAtrasadas === 1 ? "contato atrasado" : "contatos atrasados"}` : "")
          }
          className={`flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium ${
            sinoTotal === 0
              ? "text-neutral-300"
              : sinoAtrasadas > 0
              ? "bg-red-100 text-red-600"
              : "bg-brand-blue/10 text-brand-blue"
          }`}
        >
          <Bell size={12} strokeWidth={2} />
          {sinoTotal}
        </span>
        <span className="ml-auto text-xs text-neutral-400">{count}</span>
      </div>
      <div className="space-y-2">{children}</div>
    </div>
  );
}

function LeadCard({
  lead,
  stage,
  isDragging,
  arrastavel,
  tarefa,
  onOpen,
  onToggleConfirmed,
  onAvancar,
}: {
  lead: LeadRow;
  stage: ColunaFunil;
  isDragging: boolean;
  arrastavel: boolean;
  tarefa: TarefaDoContato | null;
  onOpen: () => void;
  onToggleConfirmed: () => void;
  onAvancar: () => void;
}) {
  const { attributes, listeners, setNodeRef } = useDraggable({ id: lead.id, disabled: !arrastavel });

  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      onClick={onOpen}
      className={`${
        arrastavel ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
      } rounded-xl border border-white/60 bg-white/70 p-3 shadow-sm backdrop-blur-xl transition hover:border-brand-teal hover:shadow-glow-brand ${
        isDragging ? "opacity-30" : ""
      }`}
    >
      <LeadCardContent
        lead={lead}
        stage={stage}
        tarefa={tarefa}
        onToggleConfirmed={onToggleConfirmed}
        onAvancar={onAvancar}
      />
    </div>
  );
}

function LeadCardContent({
  lead,
  stage,
  floating,
  tarefa,
  onToggleConfirmed,
  onAvancar,
  onMover,
  onTarefas,
  tarefasAbertas,
}: {
  lead: LeadRow;
  stage: ColunaFunil;
  floating?: boolean;
  tarefa?: TarefaDoContato | null;
  onToggleConfirmed?: () => void;
  onAvancar?: () => void;
  onMover?: () => void;
  onTarefas?: () => void;
  tarefasAbertas?: boolean;
}) {
  return (
    <div
      className={
        floating
          ? "w-[82vw] max-w-[340px] rounded-xl border border-brand-teal/60 bg-white p-3 shadow-2xl sm:w-64 sm:max-w-none"
          : ""
      }
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 flex-1 text-sm font-medium text-neutral-900">{lead.name}</p>
        {lead.parceiro && (
          <span className="flex-shrink-0 rounded-full bg-brand-lilac/15 px-2 py-0.5 text-[11px] font-semibold text-brand-lilac">
            🤝 Parceiro
          </span>
        )}
        {!lead.parceiro && lead.isento_taxa && (
          <span className="flex-shrink-0 rounded-full bg-brand-lilac/15 px-2 py-0.5 text-[11px] font-semibold text-brand-lilac">
            Sem taxa
          </span>
        )}
        {!floating && (
          <MenuAtalhosCliente
            clienteId={lead.id}
            nome={lead.name}
            nomeCurto={lead.display_name ?? null}
            tratamento={lead.treatment ?? null}
            whatsapp={lead.whatsapp}
            endereco={lead.address}
            eventoId={lead.nextEvent?.id ?? null}
            className="-mr-2 -mt-2 flex-shrink-0"
          />
        )}
      </div>
      {lead.city && <p className="mt-0.5 text-xs text-neutral-500">{lead.city}</p>}

      {tarefa && (
        <span
          role={onTarefas ? "button" : undefined}
          onClick={
            onTarefas
              ? (e) => {
                  e.stopPropagation();
                  onTarefas();
                }
              : undefined
          }
          className={`mt-1 flex w-fit max-w-full flex-wrap items-center gap-x-1 rounded-2xl px-2 py-0.5 text-[11px] font-medium ${
            tarefa.maisAntiga < hojeLocal()
              ? "bg-red-100 text-red-600"
              : "bg-brand-blue/10 text-brand-blue"
          }`}
        >
          <Bell size={11} strokeWidth={2} />
          {tarefa.tipos.join(" + ")}
          {tarefa.qtd > tarefa.tipos.length ? ` (${tarefa.qtd})` : ""} · {formatDate(tarefa.maisAntiga)}
          {tarefa.maisAntiga < hojeLocal() ? " · atrasada" : ""}
          {onTarefas ? (tarefasAbertas ? " ▲" : " · dar baixa ▼") : ""}
        </span>
      )}

      {lead.nextEvent ? (
        <div className="mt-1.5 flex items-center gap-1.5">
        <button
          onClick={(e) => {
            e.stopPropagation();
            onToggleConfirmed?.();
          }}
          className={`block min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold ${
            lead.nextEvent.confirmed
              ? "bg-brand-teal/10 text-brand-teal"
              : "bg-amber-100 text-amber-700"
          }`}
        >
          📅 Próximo agendamento: {diaDaSemana(lead.nextEvent.date_start)} {formatDate(lead.nextEvent.date_start)}
          <span className="block text-[11px] font-medium">
            {lead.nextEvent.confirmed ? "Confirmado ✓" : "Não confirmado · toque para marcar"}
          </span>
        </button>
        <Atalho href={linkEvento(lead.nextEvent.id)} emoji="📅" title="Abrir o atendimento na Agenda">Agenda</Atalho>
        </div>
      ) : (
        lead.data_evento && (
          <p className="mt-1 text-xs text-neutral-400">📅 {formatDate(lead.data_evento)} (previsto)</p>
        )
      )}

      {lead.is_client && (stage.key === "cliente" || stage.key === "reativar") && (
        <p className="mt-1 text-[11px] text-neutral-400">
          {lead.ultimaLocacao ? `Última locação: ${formatDate(lead.ultimaLocacao)}` : "Sem locação registrada"}
        </p>
      )}

      {lead.taxasPendentes > 0 && (
        <span
          className={`mt-1 block w-fit rounded-full px-2 py-0.5 text-[11px] font-medium ${
            (lead.taxasVencidas ?? 0) > 0
              ? "bg-red-100 text-red-600"
              : "bg-amber-100 text-amber-700"
          }`}
        >
          💳 {lead.taxasPendentes === 1 ? "Taxa pendente" : `${lead.taxasPendentes} taxas pendentes`}
          {(lead.taxasVencidas ?? 0) > 0 ? " · vencida" : ""}
          {lead.valorPendente > 0 ? ` · ${formatCurrency(lead.valorPendente)}` : ""}
        </span>
      )}
      {lead.taxasPendentes === 0 && lead.taxasPagas > 0 && (
        <span className="mt-1 block w-fit rounded-full bg-brand-teal/10 px-2 py-0.5 text-[11px] font-medium text-brand-teal">
          💳 {lead.taxasPagas === 1 ? "Taxa paga" : `${lead.taxasPagas} taxas pagas`}
        </span>
      )}

      {(lead.tags.length > 0 || lead.indicado_por) && (
        <div className="mt-2 flex flex-wrap gap-1">
          {lead.indicado_por && (
            <Link
              href={`/clientes/${lead.indicado_por}`}
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              className="rounded-full bg-[#E8789A1A] px-2 py-0.5 text-[10px] font-semibold text-[#C2456E] underline decoration-dotted underline-offset-2"
              title="Abrir a ficha de quem indicou"
            >
              Indicação · {lead.indicadorNome ?? "ver quem indicou"}
            </Link>
          )}
          {lead.tags.filter((t) => !(lead.indicado_por && t.name === "Indicação")).map((t) => (
            <span
              key={t.id}
              className="rounded-full px-2 py-0.5 text-[10px] font-medium"
              style={{ backgroundColor: `${t.color}1A`, color: t.color }}
            >
              {t.name}
            </span>
          ))}
        </div>
      )}
      {!lead.is_client && (onMover || stage.key !== "agendado") && (
        <div className="mt-2 flex gap-2">
          {onMover && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onMover();
              }}
              className="flex-1 rounded-lg border border-neutral-200 py-1.5 text-xs font-medium text-neutral-600"
            >
              Mover ▾
            </button>
          )}
          {stage.key !== "agendado" && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onAvancar?.();
              }}
              className="flex-1 rounded-lg bg-neutral-100 py-1.5 text-xs font-medium text-neutral-600 hover:bg-brand-teal/10 hover:text-brand-teal"
            >
              Avançar →
            </button>
          )}
        </div>
      )}
    </div>
  );
}
