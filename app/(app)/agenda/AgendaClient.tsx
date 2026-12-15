"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  isToday,
  startOfMonth,
  startOfWeek,
  subMonths,
} from "date-fns";
import { ptBR } from "date-fns/locale";
import { createClient } from "@/lib/supabase/client";
import { buildWazeLink, buildWhatsAppLink, formatDate } from "@/lib/format";
import { buildPedidoConfirmacaoMessage } from "@/lib/confirmacao";
import { useClientesEspecializacao } from "@/lib/usar-especializacao";
import { usePreferencias } from "@/lib/usar-preferencias";
import { exportarTabela } from "@/lib/exportar-planilha";
import { barras, rankingPor, soGraficos } from "@/lib/graficos-exportacao";
import { diasDoPeriodo, duracaoEmDias, hojeLocal } from "@/lib/period";
import { taxaVencida } from "@/lib/taxa";
import { horaCurta, textoHorario } from "@/lib/horario";
import TaxaRecebidaBotao from "@/components/TaxaRecebidaBotao";
import CancelarReservaBotao from "@/components/CancelarReservaBotao";
import { LinkCliente } from "@/components/Atalhos";
import MenuAtalhosCliente from "@/components/MenuAtalhosCliente";
import { resumoCredito, temCredito, type SaldoCredito } from "@/lib/creditos";
import type { PricingConfig, MentoriaPricingConfig } from "@/lib/rental-pricing";
import NovoEventoModal from "./NovoEventoModal";
import EditarEventoModal from "./EditarEventoModal";
import ReservarHiproModal from "./ReservarHiproModal";
import MelhoresDatasModal from "@/components/MelhoresDatasModal";
import AvailabilityImageModal from "@/components/AvailabilityImageModal";
import { avisar } from "@/components/Dialogos";
import HeroTela from "@/components/ui/HeroTela";
import { CalendarCheck, CalendarHeart, Clock3, MapPin, MessageCircle, Navigation, Star } from "lucide-react";
import { mensagemConfirmarDatasSimples, vezNaData, type InteressadoDia } from "@/lib/tirar-da-fila";
import { rotuloOrigemPedido, textoDataHora } from "@/lib/fila-datas";

// `hex` é a mesma cor de `dot`, só que em valor puro — necessário porque o
// indicador do dia no calendário (abaixo) usa conic-gradient via style
// inline quando há mais de um tipo no mesmo dia, e isso não lê classes do
// Tailwind. HIPRO 1/2 ficaram parecidos demais (teal e azul, os dois
// "esverdeados"/claros); trocado o HIPRO 2 para rosa, que também liberou
// o rosa que "Outro" usava antes — foi para o azul que sobrou do HIPRO 2.
// Mentoria ganhou amarelo, uma cor que não existia ainda na paleta.
// "outros" usava bg-brand-blue (#7EC8E3), parecido demais com o teal do
// HIPRO 1 (#3DBFB8) num pontinho pequeno — tentou-se o lilás da paleta
// (brand-lilac) antes, mas também confundiu na prática, então "outros"
// ficou em vermelho (red-500), que não é usado por nenhum outro tipo.
const EVENT_META: Record<string, { label: string; dot: string; hex: string }> = {
  hipro_1: { label: "HIPRO 1", dot: "bg-brand-teal", hex: "#3DBFB8" },
  hipro_2: { label: "HIPRO 2", dot: "bg-brand-pink", hex: "#E8789A" },
  mentoria: { label: "Mentoria", dot: "bg-yellow-400", hex: "#FACC15" },
  outros: { label: "Outro", dot: "bg-red-500", hex: "#ef4444" },
};

const WEEKDAY_LABELS = ["D", "S", "T", "Q", "Q", "S", "S"];

interface EventRow {
  id: string;
  event_type: string;
  title: string;
  date_start: string;
  // Data final quando a reserva ou locação cobre mais de um dia.
  date_end?: string | null;
  // Horário combinado (opcional).
  time_start?: string | null;
  time_end?: string | null;
  status: string;
  confirmed: boolean;
  value: number | null;
  client_id: string | null;
  equipment_id: string | null;
  clients?: {
    name: string;
    whatsapp?: string | null;
    // Cidade da cliente, mostrada no cartão para reconhecer quem é (pedido do dono, 08/11/2026).
    city?: string | null;
    state?: string | null;
    // Endereço do cadastro, para o botão do Waze (pedido do dono, 11/11/2026).
    address?: string | null;
    // Usados só na mensagem de "pedir confirmação" (ver
    // buildPedidoConfirmacaoMessage), nunca no card em si — o card
    // continua mostrando clients.name, que pode ter mais coisa
    // misturada e serve só para a equipe reconhecer o agendamento.
    treatment?: string | null;
    display_name?: string | null;
  } | null;
  rental_id: string | null;
  notes: string | null;
  taxa_status?: string | null;
  contagem_inicial?: number | null;
  contagem_inicial_em?: string | null;
  created_at?: string | null;
  // Quando "Pedir confirmação no WhatsApp" foi clicado para ESTA
  // reserva. Independente de calendar_events.confirmed: pedir e
  // confirmar são ações diferentes (ver os dois botões em renderCard).
  confirmation_message_sent_at?: string | null;
  // Reserva de HIPRO 1/2 marcada como mentoria (leva K): não muda
  // event_type nem equipment_id, só liga o destaque visual abaixo.
  is_mentoria?: boolean;
}

// Centraliza o destaque visual: reserva de equipamento marcada como
// mentoria usa a mesma cor/etiqueta do event_type 'mentoria' avulso,
// mas sem perder qual equipamento é (o rótulo normal continua junto).
// Pré-reserva = reserva de HIPRO (não mentoria) cuja taxa de reserva ainda
// está pendente, a mesma regra da etapa "Pré-reserva" do funil de clientes.
// Taxa paga ou isenta (parceiro) já é agendamento e usa a cor normal.
function ehPreReserva(e: EventRow) {
  return !!e.equipment_id && !e.is_mentoria && e.taxa_status === "pendente";
}

// Mesma cor do equipamento, em tom claro (hex com 40% de opacidade), para
// ainda dar para distinguir HIPRO 1 de HIPRO 2 enquanto a data é só
// pré-reserva. As classes do pontinho são literais para o Tailwind gerar.
const DOT_CLARO: Record<string, string> = {
  hipro_1: "bg-brand-teal/40",
  hipro_2: "bg-brand-pink/40",
};

function eventMeta(e: EventRow) {
  const base = EVENT_META[e.event_type] ?? { label: e.event_type, dot: "bg-neutral-400", hex: "#a3a3a3" };
  if (e.is_mentoria && (e.event_type === "hipro_1" || e.event_type === "hipro_2")) {
    return { label: `${base.label} · Mentoria`, dot: EVENT_META.mentoria.dot, hex: EVENT_META.mentoria.hex };
  }
  if (ehPreReserva(e) && DOT_CLARO[e.event_type]) {
    return { ...base, dot: DOT_CLARO[e.event_type], hex: `${base.hex}66` };
  }
  return base;
}

// Indicador de um dia no calendário: quando os eventos daquele dia são
// todos do mesmo tipo, é só um pontinho sólido da cor de sempre. Quando há
// mais de um tipo (ex: um HIPRO 1 e uma Mentoria no mesmo dia), o pontinho
// vira um mini "pizza" dividido nas cores de cada tipo, cada fatia
// proporcional a quantos eventos daquele tipo caem no dia (2 de um + 1 de
// outro = 2/3 + 1/3, não simplesmente 50/50 entre tipos).
function buildDayIndicator(events: EventRow[]): string {
  const cores = events.map((e) => eventMeta(e).hex);
  const unicas = Array.from(new Set(cores));
  if (unicas.length <= 1) return unicas[0] ?? "transparent";
  const contagem = new Map<string, number>();
  for (const c of cores) contagem.set(c, (contagem.get(c) ?? 0) + 1);
  let acumulado = 0;
  const fatias = unicas.map((cor) => {
    const grausFatia = (contagem.get(cor)! / cores.length) * 360;
    const trecho = `${cor} ${acumulado}deg ${acumulado + grausFatia}deg`;
    acumulado += grausFatia;
    return trecho;
  });
  return `conic-gradient(${fatias.join(", ")})`;
}

interface ClientOption {
  id: string;
  name: string;
}

interface EquipmentOption {
  id: string;
  code: string;
  name: string;
}

interface BloqueioAgenda {
  id: string;
  equipamento: string;
  tipo: "manutencao" | "recesso" | "outro";
  motivo: string | null;
  data_inicio: string;
  data_fim: string;
}

const ROTULO_BLOQUEIO_AGENDA: Record<string, string> = { manutencao: "Manutenção", recesso: "Recesso", outro: "Bloqueado" };

function toDateKey(d: Date) {
  return format(d, "yyyy-MM-dd");
}

function parseDate(dateStr: string) {
  return new Date(`${dateStr}T00:00:00`);
}

function formatDiaMes(iso: string) {
  return format(new Date(iso), "dd/MM");
}

// Abre o link do WhatsApp numa aba nova. Era uma tag de link comum antes,
// mas botão evita o bloqueio de pop-up herdado e mantém o mesmo visual.
function openInNewTab(url: string) {
  const opened = window.open(url, "_blank", "noopener,noreferrer");
  if (!opened) window.location.href = url;
}

export default function AgendaClient({
  initialEvents,
  clients,
  equipments,
  pricingConfig,
  reservationFee,
  mentoriaPricing,
  diasTaxa = 3,
  bloqueios = [],
  creditos = {},
  taxaAvisada = {},
  interessados = {},
  erroInteressados = null,
}: {
  initialEvents: EventRow[];
  clients: ClientOption[];
  equipments: EquipmentOption[];
  pricingConfig?: PricingConfig;
  reservationFee?: number;
  mentoriaPricing?: MentoriaPricingConfig;
  diasTaxa?: number;
  bloqueios?: BloqueioAgenda[];
  /** Saldo de crédito por client_id (só de quem tem reserva sem disparos). */
  creditos?: Record<string, SaldoCredito>;
  /** Reservas em que a cliente avisou pelo portal que pagou a taxa (id → quando). */
  taxaAvisada?: Record<string, string>;
  /** Data → quem tem interesse (fila de datas), na ordem de preferência. */
  interessados?: Record<string, InteressadoDia[]>;
  erroInteressados?: string | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const supabase = createClient();
  // Textos de Configurações > Mensagens (pedido de confirmação).
  const modelosMensagem = usePreferencias().mensagens;
  const especializacao = useClientesEspecializacao();

  const [currentMonth, setCurrentMonth] = useState(() => startOfMonth(new Date()));
  const [selectedDate, setSelectedDate] = useState(() => toDateKey(new Date()));
  const [addChooserOpen, setAddChooserOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [reservaModalOpen, setReservaModalOpen] = useState(false);
  // Reservar direto para uma interessada da data (cartão "Interessadas nesta data").
  const [reservaPara, setReservaPara] = useState<{ id: string; nome: string } | null>(null);
  // Oferecer outras datas a quem estava atrás na fila (data já preenchida).
  const [outrasPara, setOutrasPara] = useState<{ id: string; nome: string; data: string | null } | null>(null);
  // Atalho "Nova reserva" do ícone do app: /agenda?acao=reservar.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("acao") !== "reservar") return;
    url.searchParams.delete("acao");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    setReservaModalOpen(true);
  }, []);
  const [editingEvent, setEditingEvent] = useState<EventRow | null>(null);
  const [availabilityOpen, setAvailabilityOpen] = useState(false);
  // Estado do modal "Pedir confirmação no WhatsApp". Guarda o evento
  // inteiro (não só o id) para o modal sempre mostrar os dados exatos
  // da reserva que foi clicada — nunca de outra reserva da lista nem de
  // uma seleção anterior (era exatamente esse tipo de mistura que o
  // pedido descreveu como bug, mesmo sem ter sido reproduzido aqui).
  const [pedidoEvent, setPedidoEvent] = useState<EventRow | null>(null);
  const [pedidoMessage, setPedidoMessage] = useState("");
  const [pedidoCadastroIncompleto, setPedidoCadastroIncompleto] = useState(false);
  const [pedidoEnviando, setPedidoEnviando] = useState(false);
  // Vindo de um aviso no celular: /agenda?confirmar=<id> abre a mensagem de
  // confirmação daquela reserva (o envio é registrado ao tocar em enviar) e
  // /agenda?acao=datas abre a imagem de datas disponíveis.
  useEffect(() => {
    const url = new URL(window.location.href);
    const confirmar = url.searchParams.get("confirmar");
    const acao = url.searchParams.get("acao");
    // /agenda?evento=<id>: atalho de outras telas (Financeiro, Locações,
    // Tarefas...) que abre direto o atendimento, já no mês e no dia dele.
    const evento = url.searchParams.get("evento");
    if (evento) {
      url.searchParams.delete("evento");
      const ev = initialEvents.find((e) => e.id === evento);
      if (ev) {
        setAba(ev.event_type === "outros" ? "compromissos" : "atendimentos");
        setCurrentMonth(startOfMonth(parseDate(ev.date_start)));
        setSelectedDate(ev.date_start);
        setEditingEvent(ev);
      }
      if (!confirmar && acao !== "datas") window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    if (!confirmar && acao !== "datas") return;
    url.searchParams.delete("confirmar");
    if (acao === "datas") url.searchParams.delete("acao");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    if (acao === "datas") setAvailabilityOpen(true);
    if (confirmar) {
      const ev = initialEvents.find((e) => e.id === confirmar);
      if (ev) handlePedirConfirmacao(ev);
    }
    // Só ao abrir a tela.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [eventSearch, setEventSearch] = useState("");
  // Aqui o "período" já é o mês que a pessoa está olhando no calendário —
  // trocar de mês É o filtro de período desta tela, então não faz sentido
  // duplicar isso com um segundo seletor. O que faltava eram os filtros
  // por categoria, e são esses dois que entram agora.
  const [tipoFiltro, setTipoFiltro] = useState<string | null>(null);
  // Abas (pedido do dono, 30/10/2026): os eventos "Outro" são compromissos pessoais,
  // não atendimentos; ficam numa aba própria e fora da contagem e da confirmação.
  const [aba, setAba] = useState<"atendimentos" | "compromissos">(() =>
    searchParams.get("aba") === "compromissos" ? "compromissos" : "atendimentos"
  );
  const ehCompromisso = (e: EventRow) => e.event_type === "outros";
  const eventosDaAba = useMemo(
    () => initialEvents.filter((e) => (aba === "compromissos" ? ehCompromisso(e) : !ehCompromisso(e))),
    [initialEvents, aba]
  );
  function trocarAba(nova: "atendimentos" | "compromissos") {
    setAba(nova);
    setTipoFiltro(null);
    setConfirmadoFiltro("todos");
    const url = new URL(window.location.href);
    if (nova === "compromissos") url.searchParams.set("aba", "compromissos");
    else url.searchParams.delete("aba");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
  const [confirmadoFiltro, setConfirmadoFiltro] = useState<"todos" | "sim" | "nao">("todos");

  // Chegando aqui pela busca global (ver components/GlobalSearch.tsx), o
  // evento achado vem com a data em ?date= — pula direto pro mês/dia certo
  // em vez de precisar navegar mês a mês até achar.
  useEffect(() => {
    const dateParam = searchParams.get("date");
    if (!dateParam) return;
    setCurrentMonth(startOfMonth(parseDate(dateParam)));
    setSelectedDate(dateParam);
  }, [searchParams]);

  // Tipos que realmente existem nos eventos carregados, não uma lista fixa
  // — assim, se um equipamento novo entrar, o filtro já aparece sozinho.
  const tiposDisponiveis = useMemo(() => {
    const vistos = new Map<string, string>();
    for (const e of eventosDaAba) {
      if (!vistos.has(e.event_type)) {
        vistos.set(e.event_type, EVENT_META[e.event_type]?.label ?? e.event_type);
      }
    }
    return Array.from(vistos.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [eventosDaAba]);

  const eventosFiltrados = useMemo(() => {
    return eventosDaAba.filter((e) => {
      if (tipoFiltro && e.event_type !== tipoFiltro) return false;
      if (confirmadoFiltro === "sim" && !e.confirmed) return false;
      if (confirmadoFiltro === "nao" && e.confirmed) return false;
      return true;
    });
  }, [eventosDaAba, tipoFiltro, confirmadoFiltro]);

  const filtroAtivo = tipoFiltro !== null || confirmadoFiltro !== "todos";

  const eventSearchTerm = eventSearch.trim().toLowerCase();
  const eventMatches = useMemo(() => {
    if (!eventSearchTerm) return [];
    return eventosFiltrados
      .filter((e) => e.title.toLowerCase().includes(eventSearchTerm) || (e.clients?.name ?? "").toLowerCase().includes(eventSearchTerm))
      .slice(0, 8);
  }, [eventosFiltrados, eventSearchTerm]);

  function goToEvent(e: EventRow) {
    setCurrentMonth(startOfMonth(parseDate(e.date_start)));
    setSelectedDate(e.date_start);
    setEventSearch("");
  }

  // Dias com algum HIPRO bloqueado (manutenção, recesso...).
  const bloqueiosPorDia = useMemo(() => {
    const map = new Map<string, BloqueioAgenda[]>();
    for (const b of bloqueios) {
      for (const dia of diasDoPeriodo(b.data_inicio, b.data_fim, 400)) {
        const lista = map.get(dia) ?? [];
        lista.push(b);
        map.set(dia, lista);
      }
    }
    return map;
  }, [bloqueios]);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, EventRow[]>();
    // Reserva de vários dias aparece em cada um dos seus dias.
    for (const e of eventosFiltrados) {
      for (const dia of diasDoPeriodo(e.date_start, e.date_end)) {
        const list = map.get(dia) ?? [];
        list.push(e);
        map.set(dia, list);
      }
    }
    return map;
  }, [eventosFiltrados]);

  const needsConfirmation = useMemo(() => {
    const today = parseDate(toDateKey(new Date()));
    const in7 = new Date(today);
    in7.setDate(in7.getDate() + 7);
    if (aba === "compromissos") return [];
    return eventosFiltrados
      .filter((e) => {
        const d = parseDate(e.date_start);
        return !e.confirmed && d >= today && d <= in7;
      })
      .sort((a, b) => a.date_start.localeCompare(b.date_start));
  }, [eventosFiltrados, aba]);

  // Compromissos do dia escolhido, para avisar na aba Atendimentos (o dono trabalha sozinho).
  const compromissosNoDia = useMemo(
    () =>
      aba === "compromissos"
        ? 0
        : initialEvents.filter((e) => ehCompromisso(e) && diasDoPeriodo(e.date_start, e.date_end).includes(selectedDate)).length,
    [initialEvents, aba, selectedDate]
  );

  // Resumo do mês aberto no calendário, já com os filtros aplicados — é o
  // "total" desta tela. Não soma o histórico inteiro de propósito: quem
  // está olhando outubro quer saber quanto tem outubro, não o ano todo.
  const resumoMes = useMemo(() => {
    const inicio = startOfMonth(currentMonth);
    const fim = endOfMonth(currentMonth);
    const doMes = eventosFiltrados.filter((e) => {
      const d = parseDate(e.date_start);
      return d >= inicio && d <= fim;
    });
    const porTipo = new Map<string, number>();
    for (const e of doMes) {
      porTipo.set(e.event_type, (porTipo.get(e.event_type) ?? 0) + 1);
    }
    return {
      total: doMes.length,
      eventos: doMes,
      porTipo: Array.from(porTipo.entries())
        .map(([tipo, qtd]) => ({ tipo, label: EVENT_META[tipo]?.label ?? tipo, qtd }))
        .sort((a, b) => b.qtd - a.qtd),
    };
  }, [eventosFiltrados, currentMonth]);

  function baixarCsv() {
    exportarTabela(
      resumoMes.eventos,
      [
        { titulo: "Data", valor: (e) => formatDate(e.date_start), tipo: "data" },
        { titulo: "Data final", valor: (e) => (e.date_end && e.date_end > e.date_start ? formatDate(e.date_end) : ""), tipo: "data" },
        { titulo: "Título", valor: (e) => e.title },
        { titulo: "Tipo", valor: (e) => eventMeta(e).label },
        { titulo: "Cliente", valor: (e) => e.clients?.name ?? "" },
        { titulo: "Confirmado", valor: (e) => (e.confirmed ? "Sim" : "Não") },
        { titulo: "Valor", valor: (e) => e.value ?? "", tipo: "moeda", total: true },
      ],
      "agenda",
      format(currentMonth, "MMMM 'de' yyyy", { locale: ptBR }),
      {
        titulo: "Agenda",
        graficos: soGraficos([
          barras("Eventos por tipo", rankingPor(resumoMes.eventos, (e) => eventMeta(e).label), { serie: "Eventos", formato: "inteiro" }),
          barras("Confirmação", rankingPor(resumoMes.eventos, (e) => (e.confirmed ? "Confirmados" : "Sem confirmação")), { serie: "Eventos", formato: "inteiro", cor: "#1F9E97" }),
        ]),
      }
    );
  }

  const gridDays = useMemo(() => {
    const start = startOfWeek(startOfMonth(currentMonth), { weekStartsOn: 0 });
    const end = endOfWeek(endOfMonth(currentMonth), { weekStartsOn: 0 });
    return eachDayOfInterval({ start, end });
  }, [currentMonth]);

  // No dia, quem tem horário vem primeiro, na ordem do horário.
  const selectedDayEvents = [...(eventsByDate.get(selectedDate) ?? [])].sort(
    (a, b) => (horaCurta(a.time_start) ?? "99").localeCompare(horaCurta(b.time_start) ?? "99")
  );

  // "Confirmar reserva": SÓ muda o status. Nunca abre WhatsApp, nunca
  // manda mensagem — é a correção do bug descrito no pedido, onde as
  // duas coisas aconteciam juntas no mesmo clique. Passa a chamar a
  // RPC confirmar_agendamento (já usada pela ficha do cliente) em vez
  // de um update direto, para ficar registrado no histórico como
  // qualquer outra mudança de status.
  async function toggleConfirmed(event: EventRow) {
    const nextConfirmed = !event.confirmed;
    const { error } = await supabase.rpc("confirmar_agendamento", {
      p_event_id: event.id,
      p_confirmado: nextConfirmed,
    });
    if (error) {
      avisar("Não foi possível atualizar a confirmação. Tente novamente.", "erro");
      return;
    }
    router.refresh();
  }

  // "Pedir confirmação no WhatsApp": abre o modal com os dados desta
  // reserva especificamente (o "event" recebido por parâmetro, nunca um
  // estado global ou uma seleção anterior). Só registra o envio e abre
  // o WhatsApp quando a pessoa de fato confirma no modal — nunca muda
  // calendar_events.confirmed.
  function handlePedirConfirmacao(event: EventRow) {
    const { message, cadastroIncompleto } = buildPedidoConfirmacaoMessage({
      name: event.clients?.name,
      treatment: event.clients?.treatment,
      displayName: event.clients?.display_name,
      dateStart: event.date_start,
      modelos: modelosMensagem,
      especializacao: !!event.client_id && especializacao.has(event.client_id),
      // Quantos HIPROs ela tem nesse dia (as duas reservas da especialização).
      hipros: new Set(
        eventosDaAba
          .filter(
            (e) =>
              e.client_id === event.client_id &&
              (e.event_type === "hipro_1" || e.event_type === "hipro_2") &&
              e.status !== "cancelada" &&
              diasDoPeriodo(e.date_start, e.date_end).includes(event.date_start)
          )
          .map((e) => e.event_type)
      ).size,
    });
    setPedidoEvent(event);
    setPedidoMessage(message);
    setPedidoCadastroIncompleto(cadastroIncompleto);
  }

  async function confirmarEnvioPedido() {
    if (!pedidoEvent) return;
    const link = buildWhatsAppLink(pedidoEvent.clients?.whatsapp, pedidoMessage);
    if (!link) {
      avisar("Este cliente não tem WhatsApp cadastrado.", "erro");
      return;
    }
    setPedidoEnviando(true);
    // Grava o registro do envio (vinculado ao ID desta reserva) antes de
    // abrir o WhatsApp, para não perder o registro se a pessoa fechar a
    // aba antes de voltar. Só isso muda no banco — confirmed continua
    // como estava.
    const { error } = await supabase.rpc("registrar_pedido_confirmacao", {
      p_event_id: pedidoEvent.id,
    });
    setPedidoEnviando(false);
    if (error) {
      avisar("Não foi possível registrar o envio. Tente novamente.", "erro");
      return;
    }
    openInNewTab(link);
    setPedidoEvent(null);
    router.refresh();
  }

  function handleCreated() {
    setModalOpen(false);
    setReservaModalOpen(false);
    router.refresh();
  }

  function goToToday() {
    setCurrentMonth(startOfMonth(new Date()));
    setSelectedDate(toDateKey(new Date()));
  }

  // Reserva ainda sem disparos de cliente com crédito: selo no cartão e
  // resumo na janela do atendimento.
  function creditoDoEvento(e: { rental_id: string | null; client_id: string | null; status: string }) {
    if (e.rental_id || !e.client_id || e.status === "cancelada") return null;
    const s = creditos[e.client_id];
    return temCredito(s) ? s : null;
  }

  function renderCard(e: EventRow, comData = false) {
    const meta = eventMeta(e);
    const isPending = !e.rental_id && !!e.equipment_id && e.status === "pre_reserva";
    const credito = creditoDoEvento(e);
    return (
      <div
        key={e.id}
        onClick={() => setEditingEvent(e)}
        className="cursor-pointer rounded-xl border border-white/60 bg-white/70 p-3 shadow-sm backdrop-blur-xl transition hover:border-brand-teal hover:shadow-glow-brand"
      >
        <div className="flex items-start gap-2">
          <span className={`mt-1.5 h-2 w-2 flex-shrink-0 rounded-full ${meta.dot}`} />
          <p className="min-w-0 flex-1 text-sm font-semibold leading-snug text-neutral-900">{e.title}</p>
          {e.client_id && (
            <MenuAtalhosCliente
              clienteId={e.client_id}
              nome={e.clients?.name ?? null}
              nomeCurto={e.clients?.display_name ?? null}
              tratamento={e.clients?.treatment ?? null}
              eventoId={e.id}
              className="-mr-2 -mt-2 flex-shrink-0"
            />
          )}
        </div>

        {/* Informações em toda a largura do cartão, abaixo do título. */}
        <div className="mt-1 pl-4">
              {/* Na lista de confirmação os cartões são de dias diferentes,
                  então a data do atendimento aparece em destaque. */}
              {comData && !(e.date_end && e.date_end > e.date_start) && (
                <p className="mt-0.5 text-xs font-semibold capitalize text-brand-blue">
                  📅 {format(new Date(`${e.date_start}T00:00:00`), "EEEE, dd/MM/yyyy", { locale: ptBR })}
                </p>
              )}
              {e.date_end && e.date_end > e.date_start && (
                <p className="mt-0.5 text-[11px] font-medium text-brand-blue">
                  {formatDate(e.date_start)} a {formatDate(e.date_end)} ({duracaoEmDias(e.date_start, e.date_end)} dias, uma reserva só)
                </p>
              )}
              <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-neutral-500">
                <span className="font-medium text-neutral-700">{meta.label}</span>
                {textoHorario(e.time_start, e.time_end) && (
                  <span className="inline-flex items-center gap-0.5 rounded-full bg-sky-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-sky-800">
                    <Clock3 size={11} /> {textoHorario(e.time_start, e.time_end)}
                  </span>
                )}
                {ehPreReserva(e) && (
                  <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                    Pré-reserva
                  </span>
                )}
                {ehPreReserva(e) && taxaAvisada[e.id] && (
                  <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                    Cliente diz que pagou: conferir
                  </span>
                )}
                {ehPreReserva(e) && taxaVencida(e.created_at, hojeLocal(), diasTaxa) && (
                  <span className="rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-600">
                    Taxa vencida
                  </span>
                )}
                {/* O nome da cliente já está no título do cartão: aqui fica só o HIPRO. */}
                {e.clients?.city && (
                  <span className="inline-flex items-center gap-0.5 rounded-full bg-neutral-100 px-1.5 py-0.5 text-[10px] font-semibold text-neutral-700">
                    <MapPin size={10} />
                    {e.clients.city}
                    {e.clients.state ? ` - ${e.clients.state}` : ""}
                  </span>
                )}
                {e.clients?.name && !e.clients.city && (
                  <Link
                    href={`/clientes/cidades?cliente=${e.client_id}`}
                    onClick={(ev) => ev.stopPropagation()}
                    className="text-[10px] italic text-neutral-400 underline decoration-dotted"
                  >
                    sem cidade no cadastro · completar
                  </Link>
                )}
                {/* "sem disparos ainda" é sobre a contagem de disparos do
                    HIPRO (preço/procedimento), não tem relação com
                    mensagem de confirmação — por isso continua igual. */}
                {isPending && <span className="text-neutral-400">sem disparos ainda</span>}
                {credito && (
                  <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                    tem crédito
                  </span>
                )}
              </p>
              {/* Rastreio do pedido de confirmação, por reserva — nunca
                  aparece para quem já está confirmado, porque nesse caso
                  o pedido já cumpriu o papel dele. */}
              {!e.confirmed && (
                <p className="mt-0.5 text-[11px] text-neutral-400">
                  {e.confirmation_message_sent_at
                    ? `✓ mensagem enviada em ${formatDiaMes(e.confirmation_message_sent_at)}`
                    : "sem pedido de confirmação enviado ainda"}
                </p>
              )}
              {/* Contagem inicial guardada na reserva: aparece no card para
                  conferir sem abrir nada. */}
              {e.contagem_inicial != null && !e.rental_id && (
                <p className="mt-0.5 text-[11px] text-brand-teal">
                  Contagem inicial: {Number(e.contagem_inicial).toLocaleString("pt-BR")}
                </p>
              )}
        </div>

        <button
          onClick={(ev) => {
            ev.stopPropagation();
            toggleConfirmed(e);
          }}
          className={`mt-2 w-full rounded-lg py-2 text-xs font-semibold ${
            e.confirmed ? "bg-brand-teal/10 text-brand-teal" : "bg-amber-100 text-amber-700"
          }`}
        >
          {e.confirmed ? "Confirmado ✓" : isPending ? "Confirmar reserva" : "Não confirmado"}
        </button>

        {/* Atalhos da cliente: WhatsApp e Waze do cadastro, lado a lado e só quando existem. */}
        {(() => {
          const zap = buildWhatsAppLink(e.clients?.whatsapp);
          const waze = buildWazeLink(e.clients?.address);
          if (!zap && !waze) return null;
          return (
            <div className="mt-2 grid grid-cols-2 gap-2" onClick={(ev) => ev.stopPropagation()}>
              {zap ? (
                <a
                  href={zap}
                  target="_blank"
                  rel="noreferrer"
                  className="flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-emerald-50 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200"
                >
                  <MessageCircle size={15} /> WhatsApp
                </a>
              ) : (
                <span />
              )}
              {waze ? (
                <a
                  href={waze}
                  target="_blank"
                  rel="noreferrer"
                  className="flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-sky-50 text-xs font-semibold text-sky-700 ring-1 ring-sky-200"
                >
                  <Navigation size={15} /> Waze
                </a>
              ) : (
                <span />
              )}
            </div>
          );
        })()}

        {/* Ação independente da confirmação: manda a mensagem, nunca
            confirma sozinha (seção 2/3 do pedido). Só faz sentido
            oferecer enquanto a reserva ainda não está confirmada. */}
        {!e.confirmed && (
          <button
            onClick={(ev) => {
              ev.stopPropagation();
              handlePedirConfirmacao(e);
            }}
            className="mt-2 w-full rounded-lg border border-brand-teal/40 py-1.5 text-xs font-medium text-brand-teal hover:bg-brand-teal/5"
          >
            💬 Pedir confirmação no WhatsApp
          </button>
        )}

        {/* Taxa de reserva pendente: baixa direto no card da agenda. */}
        {ehPreReserva(e) && (
          <div className="mt-2" onClick={(ev) => ev.stopPropagation()}>
            <TaxaRecebidaBotao eventId={e.id} onDone={() => router.refresh()} />
          </div>
        )}

        {/* Cancelar direto do cartão (pedido do dono, 15/12/2026): só reserva
            de HIPRO ainda sem locação; locação continua pela janela. */}
        {!e.rental_id && !!e.equipment_id && !e.is_mentoria && e.status !== "cancelada" && (
          <CancelarReservaBotao eventId={e.id} data={e.date_start} titulo={e.title} taxaPaga={e.taxa_status === "paga"} />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <HeroTela
        etiqueta={`Agenda · ${format(currentMonth, "MMMM 'de' yyyy", { locale: ptBR })}`}
        rotulo={
          aba === "compromissos"
            ? filtroAtivo ? "Compromissos (filtrado)" : "Compromissos no mês"
            : filtroAtivo ? "Atendimentos (filtrado)" : "Atendimentos no mês"
        }
        valor={resumoMes.total}
        apoio={
          resumoMes.total === 0
            ? "Nada marcado neste mês"
            : resumoMes.porTipo
                .slice(0, 3)
                .map((t) => `${t.label} ${t.qtd}`)
                .join(" · ")
        }
        chips={aba === "compromissos" ? [] : [
          needsConfirmation.length > 0
            ? { texto: `${needsConfirmation.length} sem confirmação nos próximos 7 dias`, icone: Clock3, tom: "ruim" }
            : { texto: "Próximos 7 dias confirmados", icone: CalendarCheck, tom: "bom" },
        ]}
      />
      <div role="tablist" aria-label="Tipo de agenda" className="grid grid-cols-2 gap-1 rounded-2xl bg-neutral-100 p-1">
        {(
          [
            ["atendimentos", "Atendimentos", initialEvents.filter((e) => !ehCompromisso(e)).length],
            ["compromissos", "Compromissos", initialEvents.filter(ehCompromisso).length],
          ] as const
        ).map(([valor, rotulo]) => (
          <button
            key={valor}
            type="button"
            role="tab"
            aria-selected={aba === valor}
            onClick={() => trocarAba(valor)}
            className={`min-h-[44px] rounded-xl text-sm font-bold transition ${aba === valor ? "bg-white text-neutral-900 shadow-sm" : "text-neutral-500"}`}
          >
            {rotulo}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="sr-only">Agenda</h1>
        <div className="flex gap-2 self-start sm:self-auto">
          <Link
            href="/agenda-hoje"
            className="rounded-xl border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-600"
          >
            Próximas locações
          </Link>
          <Link
            href="/agenda/encaixe"
            className="inline-flex items-center gap-1 rounded-xl border border-brand-teal px-3 py-1.5 text-xs font-medium text-brand-teal"
          >
            <MapPin size={13} /> Oferecer datas
          </Link>
          <button
            onClick={() => setAvailabilityOpen(true)}
            className="rounded-xl border border-brand-teal px-3 py-1.5 text-xs font-medium text-brand-teal"
          >
            📅 Datas disponíveis
          </button>
          <button
            onClick={goToToday}
            className="rounded-xl border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-600"
          >
            Hoje
          </button>
        </div>
      </div>

      <div className="relative">
        <input
          placeholder="Buscar evento por título ou cliente..."
          value={eventSearch}
          onChange={(e) => setEventSearch(e.target.value)}
          className="w-full rounded-xl border border-neutral-200 px-4 py-2.5 text-sm focus:outline-none focus:ring-1 focus:ring-brand-teal sm:max-w-sm"
        />
        {eventSearchTerm && (
          <div className="mt-1 w-full overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-lg sm:max-w-sm">
            {eventMatches.length === 0 ? (
              <p className="px-3 py-2 text-sm text-neutral-400">Nenhum evento bate com essa busca.</p>
            ) : (
              eventMatches.map((e) => (
                // Div em vez de botão: o nome da cliente é um link e não pode
                // ficar dentro de outro botão.
                <div
                  key={e.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => goToEvent(e)}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter" || ev.key === " ") goToEvent(e);
                  }}
                  className="block w-full cursor-pointer px-3 py-2 text-left text-sm hover:bg-neutral-50"
                >
                  <span className="font-medium text-neutral-800">{e.title}</span>
                  <span className="ml-2 text-xs text-neutral-400">
                    {formatDate(e.date_start)}
                    {e.clients?.name && (
                      <>
                        {" · "}
                        <LinkCliente id={e.client_id}>{e.clients.name}</LinkCliente>
                      </>
                    )}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select
          value={tipoFiltro ?? ""}
          onChange={(e) => setTipoFiltro(e.target.value || null)}
          className="rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-600"
        >
          <option value="">Todos os tipos</option>
          {tiposDisponiveis.map(([tipo, label]) => (
            <option key={tipo} value={tipo}>
              {label}
            </option>
          ))}
        </select>
        {aba === "atendimentos" && (
        <select
          value={confirmadoFiltro}
          onChange={(e) => setConfirmadoFiltro(e.target.value as "todos" | "sim" | "nao")}
          className="rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs text-neutral-600"
        >
          <option value="todos">Confirmado e não confirmado</option>
          <option value="sim">Só confirmados</option>
          <option value="nao">Só não confirmados</option>
        </select>
        )}
        {filtroAtivo && (
          <button
            type="button"
            onClick={() => {
              setTipoFiltro(null);
              setConfirmadoFiltro("todos");
            }}
            className="text-xs text-neutral-400 underline underline-offset-2"
          >
            Limpar filtros
          </button>
        )}
        <button
          type="button"
          onClick={baixarCsv}
          disabled={resumoMes.total === 0}
          className="ml-auto rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-600 disabled:opacity-50"
        >
          Exportar planilha do mês
        </button>
      </div>

      <p className="text-xs text-neutral-500">
        {resumoMes.total === 0
          ? `Nenhum evento em ${format(currentMonth, "MMMM", { locale: ptBR })}${filtroAtivo ? " com esse filtro" : ""}.`
          : `${resumoMes.total} ${resumoMes.total === 1 ? "evento" : "eventos"} em ${format(currentMonth, "MMMM", {
              locale: ptBR,
            })}${filtroAtivo ? " (filtrado)" : ""}: ${resumoMes.porTipo.map((t) => `${t.label} ${t.qtd}`).join(" · ")}`}
      </p>

      {needsConfirmation.length > 0 && (
        <div id="confirmacoes" className="scroll-mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <p className="mb-2 text-sm font-semibold text-amber-800">
            ⚠️ Precisam de confirmação (próximos 7 dias)
          </p>
          <div className="space-y-2">{needsConfirmation.map((e) => renderCard(e, true))}</div>
        </div>
      )}

      <div className="rounded-2xl border border-white/60 bg-white/70 p-3 shadow-sm backdrop-blur-xl">
        <div className="mb-3 flex items-center justify-between">
          <button
            onClick={() => setCurrentMonth((m) => subMonths(m, 1))}
            className="rounded-lg px-2 py-1 text-neutral-500 hover:bg-neutral-100"
            aria-label="Mês anterior"
          >
            ‹
          </button>
          <p className="text-sm font-semibold capitalize text-neutral-900">
            {format(currentMonth, "MMMM 'de' yyyy", { locale: ptBR })}
          </p>
          <button
            onClick={() => setCurrentMonth((m) => addMonths(m, 1))}
            className="rounded-lg px-2 py-1 text-neutral-500 hover:bg-neutral-100"
            aria-label="Próximo mês"
          >
            ›
          </button>
        </div>

        <div className="grid grid-cols-7 gap-y-1 text-center">
          {WEEKDAY_LABELS.map((w, i) => (
            <div key={i} className="text-[11px] font-medium text-neutral-400">
              {w}
            </div>
          ))}

          {gridDays.map((day) => {
            const key = toDateKey(day);
            const dayEvents = eventsByDate.get(key) ?? [];
            const inMonth = isSameMonth(day, currentMonth);
            const selected = key === selectedDate;
            const today = isToday(day);
            const hasEvents = dayEvents.length > 0;
            // Cor (ou conic-gradient, quando há mais de um tipo no dia) do
            // anel — o mesmo valor que antes virava o pontinho embaixo do
            // número agora contorna o número, no estilo do calendário do
            // iOS: o dia continua legível e a cor do evento fica em volta
            // dele, não escondida num pontinho pequeno.
            const anelCor = hasEvents ? buildDayIndicator(dayEvents) : null;

            const numero = (
              <button
                onClick={() => setSelectedDate(key)}
                className={`flex h-full w-full items-center justify-center rounded-full text-xs transition ${
                  selected
                    ? "bg-brand-gradient font-semibold text-white shadow-glow-teal"
                    : today && !hasEvents
                    ? "border border-brand-teal text-brand-teal"
                    : today
                    ? "font-semibold text-brand-teal"
                    : inMonth
                    ? "text-neutral-700 hover:bg-neutral-100"
                    : "text-neutral-300"
                }`}
              >
                {day.getDate()}
              </button>
            );

            return (
              <div key={key} className="relative mx-auto flex h-10 w-10 items-center justify-center">
                {aba === "atendimentos" && (interessados[key]?.length ?? 0) > 0 && (
                  <span
                    className="pointer-events-none absolute -right-0.5 -top-0.5 z-10 flex h-4 min-w-4 items-center justify-center rounded-full bg-violet-600 px-1 text-[9px] font-bold text-white ring-2 ring-white"
                    title="Pessoas com interesse nesta data"
                  >
                    {interessados[key].length}
                  </span>
                )}
                {bloqueiosPorDia.has(key) && (
                  <span
                    className="pointer-events-none absolute bottom-0 left-1/2 h-[3px] w-5 -translate-x-1/2 rounded-full bg-neutral-400"
                    title="HIPRO bloqueado"
                  />
                )}
                {hasEvents && !selected ? (
                  <div
                    className="flex h-9 w-9 items-center justify-center rounded-full p-[2px]"
                    style={{ background: anelCor ?? undefined }}
                  >
                    <div className="flex h-full w-full items-center justify-center rounded-full bg-white">
                      {numero}
                    </div>
                  </div>
                ) : (
                  <div className="flex h-9 w-9 items-center justify-center">{numero}</div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <p className="text-[11px] text-neutral-400">
        Anel claro no dia = pré-reserva (taxa de reserva pendente). Anel com a cor cheia = agendamento (taxa paga ou
        isenta). Traço cinza embaixo do dia = HIPRO bloqueado (manutenção, recesso). Número roxo no canto = pessoas
        com interesse na data (ainda não é reserva).
      </p>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <p className="text-sm font-medium text-neutral-500">
            {formatDate(selectedDate)}
          </p>
          <button
            onClick={() => setAddChooserOpen((v) => !v)}
            className="rounded-xl bg-brand-gradient px-3 py-1.5 text-xs font-medium text-white shadow-glow-teal transition hover:brightness-110 active:scale-[0.98]"
          >
            + Adicionar
          </button>
        </div>

        {addChooserOpen && (
          <div className="mb-3 flex gap-2">
            <button
              onClick={() => {
                setAddChooserOpen(false);
                setReservaModalOpen(true);
              }}
              className="flex-1 rounded-xl border border-brand-teal py-2 text-xs font-medium text-brand-teal"
            >
              Reservar HIPRO
            </button>
            <button
              onClick={() => {
                setAddChooserOpen(false);
                setModalOpen(true);
              }}
              className="flex-1 rounded-xl border border-neutral-300 py-2 text-xs font-medium text-neutral-600"
            >
              Outro evento
            </button>
          </div>
        )}

        <div className="space-y-2">
          {aba === "atendimentos" && erroInteressados && (
            <p className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700">Não consegui ler quem tem interesse nas datas: {erroInteressados}</p>
          )}
          {aba === "atendimentos" && (interessados[selectedDate]?.length ?? 0) > 0 && (() => {
            const lista = interessados[selectedDate];
            const vez = vezNaData(lista);
            // Dia cheio: os dois HIPROs com atendimento ou bloqueio.
            const ocupados = new Set(
              eventosDaAba
                .filter((e) => (e.event_type === "hipro_1" || e.event_type === "hipro_2") && e.status !== "cancelada" && diasDoPeriodo(e.date_start, e.date_end).includes(selectedDate))
                .map((e) => e.event_type)
            );
            const bloq = bloqueiosPorDia.get(selectedDate)?.length ?? 0;
            const cheio = ocupados.size + bloq >= 2;
            return (
              <section className="space-y-2 rounded-xl border border-violet-200 bg-violet-50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-sm font-bold text-violet-900">
                    <CalendarHeart size={16} /> {lista.length === 1 ? "1 pessoa interessada" : `${lista.length} pessoas interessadas`} nesta data
                  </p>
                  <Link href="/agenda/fila" className="flex-shrink-0 text-xs font-semibold text-violet-800 underline">
                    Ver na fila
                  </Link>
                </div>
                <p className="text-xs text-violet-800">Ainda não é reserva. Quem pediu primeiro tem a preferência.</p>
                <ol className="space-y-1.5">
                  {lista.map((p) => {
                    const ehVez = vez?.clientId === p.clientId;
                    // Perguntar só sobre esta data (pedido do dono, 15/12/2026).
                    const perguntar = buildWhatsAppLink(
                      p.whatsapp,
                      mensagemConfirmarDatasSimples({ saudacao: p.saudacao, datas: [{ data: selectedDate, total: lista.length }] })
                    );
                    return (
                      <li key={p.clientId} className={`flex items-center gap-2 rounded-lg bg-white p-2 ${ehVez ? "ring-1 ring-violet-400" : ""}`}>
                        <span className={`flex h-6 w-8 flex-shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${ehVez ? "bg-violet-600 text-white" : "bg-neutral-100 text-neutral-600"}`}>
                          {p.posicao}ª
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-neutral-900">
                            <Link href={`/clientes/${p.clientId}`}>{p.nome}</Link>
                            {ehVez && (
                              <span className="ml-1.5 inline-flex items-center gap-0.5 rounded-full bg-violet-100 px-1.5 py-0.5 text-[10px] font-semibold text-violet-800">
                                <Star size={10} /> Preferência
                              </span>
                            )}
                          </p>
                          <p className="text-[11px] text-neutral-500">
                            Pediu em {textoDataHora(p.pediuEm)} · {rotuloOrigemPedido(p.origem)}
                            {p.naoAvisada && <span className="font-semibold text-amber-700"> · não avisada de que não é reserva</span>}
                            {p.prazoAte && (
                              <span className={p.prazoVencido ? "font-semibold text-rose-700" : "font-semibold text-amber-700"}>
                                {p.prazoVencido ? " · prazo vencido" : ` · prazo até ${textoDataHora(p.prazoAte)}`}
                              </span>
                            )}
                          </p>
                          {perguntar && (
                            <a
                              href={perguntar}
                              target="_blank"
                              rel="noopener noreferrer"
                              data-conversa-cliente={p.clientId}
                              data-conversa-nome={p.nome}
                              data-conversa-origem="agenda"
                              className="mt-1 inline-flex items-center gap-1 rounded-lg border border-[#25D366] bg-white px-2 py-1 text-[11px] font-semibold text-emerald-800"
                            >
                              <MessageCircle size={12} /> Perguntar se fica com a data
                            </a>
                          )}
                        </div>
                        {cheio ? (
                          <button
                            type="button"
                            onClick={() => setOutrasPara({ id: p.clientId, nome: p.nome, data: selectedDate })}
                            className="flex-shrink-0 rounded-lg border border-violet-300 px-2.5 py-1.5 text-xs font-semibold text-violet-800"
                          >
                            Outras datas
                          </button>
                        ) : (
                          <div className="flex flex-shrink-0 flex-col gap-1">
                            <button
                              type="button"
                              onClick={() => setReservaPara({ id: p.clientId, nome: p.nome })}
                              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold ${ehVez ? "bg-violet-700 text-white" : "border border-violet-300 text-violet-800"}`}
                            >
                              Reservar
                            </button>
                            {!ehVez && (
                              <button
                                type="button"
                                onClick={() => setOutrasPara({ id: p.clientId, nome: p.nome, data: null })}
                                className="rounded-lg px-2.5 py-1 text-[11px] font-semibold text-violet-800 underline"
                              >
                                Outras datas
                              </button>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </section>
            );
          })()}
          {(bloqueiosPorDia.get(selectedDate) ?? []).map((b) => (
            <div
              key={b.id}
              className="flex items-start gap-2 rounded-xl border border-neutral-300 bg-neutral-100 p-3 text-xs text-neutral-700"
            >
              <span>🔒</span>
              <div className="min-w-0">
                <p className="font-medium">
                  {b.equipamento} bloqueado · {ROTULO_BLOQUEIO_AGENDA[b.tipo] ?? "Bloqueado"}
                </p>
                <p className="text-[11px] text-neutral-500">
                  {formatDate(b.data_inicio)} a {formatDate(b.data_fim)}
                  {b.motivo ? ` · ${b.motivo}` : ""} · não aceita reserva nesses dias
                </p>
              </div>
            </div>
          ))}
          {selectedDayEvents.map((e) => renderCard(e))}
          {compromissosNoDia > 0 && (
            <button
              type="button"
              onClick={() => trocarAba("compromissos")}
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-left text-xs text-neutral-600"
            >
              Você tem {compromissosNoDia} {compromissosNoDia === 1 ? "compromisso pessoal" : "compromissos pessoais"} neste dia · ver na aba Compromissos
            </button>
          )}
          {selectedDayEvents.length === 0 && (
            <div className="rounded-xl border border-dashed border-neutral-300/70 bg-white/50 py-8 text-center text-neutral-400 backdrop-blur-xl">
              Nenhum evento nesse dia.
            </div>
          )}
        </div>
      </div>

      {modalOpen && (
        <NovoEventoModal
          clients={clients}
          defaultDate={selectedDate}
          onClose={() => setModalOpen(false)}
          onCreated={handleCreated}
        />
      )}

      {reservaModalOpen && (
        <ReservarHiproModal
          clients={clients}
          equipments={equipments}
          defaultDate={selectedDate}
          interessados={interessados}
          onClose={() => setReservaModalOpen(false)}
          onCreated={handleCreated}
        />
      )}

      {reservaPara && (
        <ReservarHiproModal
          clients={clients}
          equipments={equipments}
          defaultDate={selectedDate}
          fixedClientId={reservaPara.id}
          fixedClientName={reservaPara.nome}
          interessados={interessados}
          onClose={() => setReservaPara(null)}
          onCreated={() => {
            setReservaPara(null);
            handleCreated();
          }}
        />
      )}

      {outrasPara && (
        <MelhoresDatasModal clienteId={outrasPara.id} nome={outrasPara.nome} dataPreenchida={outrasPara.data} onClose={() => setOutrasPara(null)} />
      )}

      {editingEvent && (
        <EditarEventoModal
          event={editingEvent}
          clients={clients}
          pricingConfig={pricingConfig}
          reservationFee={reservationFee}
          mentoriaPricing={mentoriaPricing}
          resumoCreditoCliente={(() => {
            const c = creditoDoEvento(editingEvent);
            return c ? resumoCredito(c) : null;
          })()}
          onClose={() => setEditingEvent(null)}
          onSaved={() => {
            setEditingEvent(null);
            router.refresh();
          }}
          onDeleted={() => {
            setEditingEvent(null);
            router.refresh();
          }}
        />
      )}

      {availabilityOpen && <AvailabilityImageModal mode="agenda" onClose={() => setAvailabilityOpen(false)} />}

      {pedidoEvent && (
        <div
          className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center"
          onClick={() => setPedidoEvent(null)}
        >
          <div
            className="w-full max-w-md rounded-t-2xl bg-white/95 p-5 shadow-2xl backdrop-blur-2xl sm:rounded-3xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="mb-1 text-lg font-semibold text-neutral-900">
              Pedir confirmação no WhatsApp
            </h2>
            <p className="mb-3 text-xs text-neutral-500">
              <LinkCliente id={pedidoEvent.client_id}>{pedidoEvent.clients?.name ?? "Cliente"}</LinkCliente> ·{" "}
              {formatDate(pedidoEvent.date_start)}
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
                onClick={() => setPedidoEvent(null)}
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
