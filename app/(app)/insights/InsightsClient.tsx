"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { mensagemDeErro } from "../assistente/mensagem-erro";
import { useSomenteLeitura } from "@/components/SomenteLeitura";
import { CATEGORIAS_INSIGHT, categoriaInfo, ordenarInsights, perguntaParaAprofundar, type Insight } from "@/lib/insights";
import { Archive, Brain, Check, ChevronDown, ChevronUp, Copy, ListChecks, Sparkles, Target, ThumbsDown, ThumbsUp, Undo2 } from "lucide-react";
import { formatCurrency } from "@/lib/format";
import { fraseDoResultado, inicioDaMedicao, clientesMedidas, resultadoDoInsight, resumoDosResultados, type EventoResultado, type LocacaoResultado, type ResultadoInsight } from "@/lib/insights-resultado";
import { registrarConversa } from "@/lib/registrar-conversa";
import { avisar } from "@/components/Dialogos";
import type { SaudeComCliente } from "@/lib/carregar-saude-clientes";
import FilaInsight, { type ClienteFila } from "./FilaInsight";
import { ROTULO_MUDANCA, fraseDaAtualizacao, rotuloIdade, substituidosPelaRodada, type AtualizacaoInsight } from "@/lib/insights-atualizacao";
import { carregarAtualizacaoInsights } from "@/lib/carregar-atualizacao-insights";
import { Clock } from "lucide-react";
import SaudeClientes from "./SaudeClientes";
import TravasConversas from "./TravasConversas";
import RankingClientes from "./RankingClientes";
import type { ClienteRankingComDados } from "@/lib/carregar-ranking-clientes";

const FRASES_ESPERA = [
  "Lendo o funil e os leads parados...",
  "Olhando quem alugava e sumiu...",
  "Cruzando ticket, disparos e faixas de preço...",
  "Conferindo lucro por cliente e por cidade...",
  "Procurando dias vazios e rotas na agenda...",
  "Separando o que mais mexe no caixa...",
  "Escrevendo os próximos passos...",
];

function CartaoInsight({
  insight,
  nomes,
  onMudar,
  somenteLeitura,
  resultado,
  onFila,
  atualizacao,
  hoje,
}: {
  atualizacao: AtualizacaoInsight | null;
  hoje: string;
  insight: Insight;
  nomes: Map<string, string>;
  onMudar: (id: string, campos: Partial<Insight>) => void;
  somenteLeitura: boolean;
  resultado: ResultadoInsight | null;
  onFila: () => void;
}) {
  const chamadas = Object.keys(insight.contatos ?? {}).length;
  const cat = categoriaInfo(insight.categoria);
  const [aberto, setAberto] = useState(insight.status === "novo");
  const [copiado, setCopiado] = useState(false);
  const apagado = insight.status !== "novo";

  async function copiarAcao() {
    if (!insight.acao) return;
    try {
      await navigator.clipboard.writeText(insight.acao);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 1500);
    } catch {
      // sem permissão de copiar
    }
  }

  return (
    <div className={`rounded-2xl border bg-white p-4 shadow-sm ${apagado ? "opacity-60" : ""}`}>
      <button onClick={() => setAberto((v) => !v)} className="flex w-full items-start justify-between gap-3 text-left">
        <div className="min-w-0">
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${cat.cor}`}>
              {cat.emoji} {cat.rotulo}
            </span>
            <span className="text-[11px]" title="Impacto">
              {"🔥".repeat(Math.max(1, Math.min(3, insight.impacto)))}
            </span>
            {insight.status === "feito" && <span className="text-[11px] font-medium text-emerald-700">✓ feito</span>}
            {insight.status === "arquivado" && <span className="text-[11px] text-neutral-500">arquivado</span>}
            <span className={`inline-flex items-center gap-1 text-[11px] ${atualizacao?.desatualizado && insight.status === "novo" ? "font-medium text-amber-700" : "text-neutral-400"}`}>
              <Clock size={11} /> {rotuloIdade(insight.created_at, hoje)}
            </span>
          </div>
          <p className="text-[15px] font-semibold leading-snug text-neutral-900">{insight.titulo}</p>
        </div>
        {aberto ? <ChevronUp size={18} className="mt-1 flex-shrink-0 text-neutral-400" /> : <ChevronDown size={18} className="mt-1 flex-shrink-0 text-neutral-400" />}
      </button>

      {aberto && (
        <div className="mt-3 space-y-3">
          {atualizacao && insight.status === "novo" && (atualizacao.desatualizado || fraseDaAtualizacao(atualizacao)) && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-[13px] leading-relaxed text-amber-900">
              <p className="text-xs font-semibold uppercase tracking-wide text-amber-800">Atualizado com os dados de hoje</p>
              {fraseDaAtualizacao(atualizacao) && <p className="mt-1">{fraseDaAtualizacao(atualizacao)}</p>}
              {atualizacao.desatualizado && (
                <p className="mt-1">Os números do texto são de {atualizacao.dias} dias atrás. Para a leitura de hoje, gere uma rodada nova.</p>
              )}
              {atualizacao.clientes.length > 0 && atualizacao.pendentes.length === 0 && (
                <p className="mt-1 font-medium">Todas as clientes deste insight já andaram. Dá para marcar como feito.</p>
              )}
            </div>
          )}

          <p className="whitespace-pre-wrap text-sm leading-relaxed text-neutral-700">{insight.texto}</p>

          {insight.acao && (
            <div className="rounded-xl border border-brand-teal/30 bg-brand-teal/10 p-3">
              <div className="mb-1 flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wide text-brand-teal-dark">Próximo passo</p>
                <button onClick={copiarAcao} className="flex items-center gap-1 text-[11px] font-medium text-brand-teal-dark">
                  <Copy size={12} /> {copiado ? "Copiado" : "Copiar"}
                </button>
              </div>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-neutral-800">{insight.acao}</p>
            </div>
          )}

          {insight.evidencia && <p className="text-xs leading-relaxed text-neutral-500">📊 {insight.evidencia}</p>}

          {resultado && (
            <div className={`rounded-xl border p-3 ${resultado.agendaram.length ? "border-emerald-200 bg-emerald-50" : "border-neutral-200 bg-neutral-50"}`}>
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-neutral-600">
                <Target size={13} /> Resultado
              </p>
              <p className="mt-1 text-sm leading-relaxed text-neutral-800">{fraseDoResultado(resultado, formatCurrency)}</p>
              {resultado.agendaram.length > 0 && (
                <p className="mt-1 text-xs text-neutral-600">Marcaram: {resultado.agendaram.map((id) => nomes.get(id) ?? "Cliente").join(", ")}</p>
              )}
            </div>
          )}

          {!somenteLeitura && insight.client_ids.length > 0 && (atualizacao?.pendentes.length ?? 1) > 0 && (
            <button
              onClick={onFila}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2.5 text-sm font-semibold text-white"
            >
              <ListChecks size={15} /> {chamadas ? `Continuar a fila (${chamadas} de ${insight.client_ids.length} chamadas)` : `Chamar as ${insight.client_ids.length === 1 ? "cliente" : `${insight.client_ids.length} clientes`} uma por uma`}
            </button>
          )}

          {insight.client_ids.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {insight.client_ids.map((id) => {
                const sit = atualizacao?.clientes.find((c) => c.clientId === id);
                return (
                  <Link
                    key={id}
                    href={`/clientes/${id}`}
                    className={`rounded-full border px-2.5 py-1 text-xs ${sit?.mudanca === "marcou" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : sit?.mudanca ? "border-sky-200 bg-sky-50 text-sky-800" : "border-neutral-200 bg-neutral-50 text-neutral-700"}`}
                  >
                    {nomes.get(id) ?? "Cliente"}
                    {sit?.mudanca && sit.quando ? ` · ${ROTULO_MUDANCA[sit.mudanca]} ${sit.quando.slice(8, 10)}/${sit.quando.slice(5, 7)}` : ""}
                  </Link>
                );
              })}
            </div>
          )}

          <Link
            href={`/assistente?auto=1&pergunta=${encodeURIComponent(perguntaParaAprofundar(insight))}`}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-brand-gradient px-3 py-2.5 text-sm font-semibold text-white"
          >
            <Sparkles size={15} /> Colocar em prática com o assistente
          </Link>

          {!somenteLeitura && (
            <div className="flex items-center justify-between gap-2 border-t border-neutral-100 pt-3">
              <div className="flex gap-1.5">
                <button
                  onClick={() => onMudar(insight.id, { util: insight.util === true ? null : true })}
                  className={`rounded-lg border px-2.5 py-1.5 ${insight.util === true ? "border-emerald-300 bg-emerald-50 text-emerald-700" : "border-neutral-200 text-neutral-500"}`}
                  aria-label="Útil"
                >
                  <ThumbsUp size={15} />
                </button>
                <button
                  onClick={() => onMudar(insight.id, { util: insight.util === false ? null : false })}
                  className={`rounded-lg border px-2.5 py-1.5 ${insight.util === false ? "border-rose-300 bg-rose-50 text-rose-700" : "border-neutral-200 text-neutral-500"}`}
                  aria-label="Não útil"
                >
                  <ThumbsDown size={15} />
                </button>
              </div>
              {insight.status === "novo" ? (
                <div className="flex gap-1.5">
                  <button
                    onClick={() => onMudar(insight.id, { status: "arquivado" })}
                    className="flex items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs text-neutral-600"
                  >
                    <Archive size={13} /> Arquivar
                  </button>
                  <button
                    onClick={() => onMudar(insight.id, { status: "feito" })}
                    className="flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    <Check size={13} /> Fiz
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => onMudar(insight.id, { status: "novo" })}
                  className="flex items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs text-neutral-600"
                >
                  <Undo2 size={13} /> Voltar para a lista
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function InsightsClient({ hoje, saude, saudeErro, ranking, rankingErro }: { hoje: string; saude: SaudeComCliente[]; saudeErro: string | null; ranking: ClienteRankingComDados[]; rankingErro: string | null }) {
  const supabase = createClient();
  const somenteLeitura = useSomenteLeitura();
  const [insights, setInsights] = useState<Insight[] | null>(null);
  const [nomes, setNomes] = useState<Map<string, string>>(new Map());
  const [filtro, setFiltro] = useState<string>("todos");
  const [foco, setFoco] = useState<string>("tudo");
  const [gerando, setGerando] = useState(false);
  const [frase, setFrase] = useState(0);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [verFeitos, setVerFeitos] = useState(false);
  const [clientes, setClientes] = useState<Map<string, ClienteFila>>(new Map());
  const [resultados, setResultados] = useState<Map<string, ResultadoInsight>>(new Map());
  const [semColunaContatos, setSemColunaContatos] = useState(false);
  const [filaDe, setFilaDe] = useState<string | null>(null);
  const [atualizacoes, setAtualizacoes] = useState<Map<string, AtualizacaoInsight>>(new Map());

  async function carregar() {
    const campos = "id, categoria, titulo, texto, acao, evidencia, impacto, client_ids, status, util, created_at, resolvido_em";
    const primeira = await supabase.from("insights").select(`${campos}, contatos`).order("created_at", { ascending: false }).limit(300);
    let data: unknown[] | null = primeira.data;
    let error = primeira.error;
    let semColuna = false;
    // Antes do SQL de 03/12/2026 não há a coluna contatos: carrega sem ela.
    if (error && /contatos/.test(error.message)) {
      semColuna = true;
      const segunda = await supabase.from("insights").select(campos).order("created_at", { ascending: false }).limit(300);
      data = segunda.data;
      error = segunda.error;
    }
    setSemColunaContatos(semColuna);
    if (error) {
      setErro("Não consegui abrir os insights.");
      setInsights([]);
      return;
    }
    const lista = (data ?? []) as Insight[];
    setInsights(lista);
    const ids = Array.from(new Set(lista.flatMap((i) => [...(i.client_ids ?? []), ...Object.keys(i.contatos ?? {})])));
    if (ids.length) {
      const { data: cs } = await supabase.from("clients").select("id, name, display_name, treatment, whatsapp, city, is_client").in("id", ids);
      const mapa = new Map((cs ?? []).map((c) => [c.id, c as ClienteFila]));
      setClientes(mapa);
      setNomes(new Map((cs ?? []).map((c) => [c.id, [c.treatment, c.display_name || c.name].filter(Boolean).join(" ")])));
    }
    await Promise.all([medirResultados(lista), conferirMudancas(lista)]);
  }

  // Insights envelhecem: o que aconteceu com as clientes depois que cada um foi gerado.
  async function conferirMudancas(lista: Insight[]) {
    try {
      setAtualizacoes(await carregarAtualizacaoInsights(supabase, lista.filter((i) => i.status === "novo"), hoje));
    } catch {
      // sem a conferência os cartões seguem como estavam
    }
  }

  // Cérebro 2.5: resultado de cada insight em que o dono agiu (Fiz ou fila).
  async function medirResultados(lista: Insight[]) {
    const comAcao = lista.filter((i) => inicioDaMedicao({ ...i, resolvido_em: i.resolvido_em ?? null, contatos: i.contatos ?? null }) && clientesMedidas({ ...i, resolvido_em: i.resolvido_em ?? null, contatos: i.contatos ?? null }).length);
    if (!comAcao.length) {
      setResultados(new Map());
      return;
    }
    const ids = Array.from(new Set(comAcao.flatMap((i) => clientesMedidas({ ...i, resolvido_em: i.resolvido_em ?? null, contatos: i.contatos ?? null }))));
    const desde = comAcao.map((i) => inicioDaMedicao({ ...i, resolvido_em: i.resolvido_em ?? null, contatos: i.contatos ?? null }) as string).sort()[0];
    const { data: evs, error } = await supabase
      .from("calendar_events")
      .select("client_id, created_at, status, event_type, rental_id, is_test")
      .in("client_id", ids)
      .gte("created_at", desde)
      .limit(2000);
    if (error) return;
    const eventos = (evs ?? []) as EventoResultado[];
    const rentalIds = Array.from(new Set(eventos.map((e) => e.rental_id).filter((r): r is string => !!r)));
    let locacoes: LocacaoResultado[] = [];
    if (rentalIds.length) {
      const { data: ls } = await supabase
        .from("rentals_contabilizaveis")
        .select("id, calculated_value, valor_deslocamento, deslocamento_incluso_no_valor")
        .in("id", rentalIds);
      locacoes = (ls ?? []) as LocacaoResultado[];
    }
    const mapa = new Map<string, ResultadoInsight>();
    for (const i of comAcao) {
      const r = resultadoDoInsight({ ...i, resolvido_em: i.resolvido_em ?? null, contatos: i.contatos ?? null }, eventos, locacoes, hoje);
      if (r) mapa.set(i.id, r);
    }
    setResultados(mapa);
  }

  // Fila: registra a conversa (Relacionamento) e guarda o contato no insight.
  async function registrarContatoDaFila(insight: Insight, c: ClienteFila, comoFoi: string): Promise<boolean> {
    const falha = await registrarConversa(supabase, {
      clientId: c.id,
      ehCliente: !!c.is_client,
      titulo: `Conversa (${comoFoi}, Cérebro): ${insight.titulo}`,
      hoje,
    });
    if (falha) {
      avisar(falha, "erro");
      return false;
    }
    const contatos = { ...(insight.contatos ?? {}), [c.id]: new Date().toISOString() };
    setInsights((l) => (l ?? []).map((i) => (i.id === insight.id ? { ...i, contatos } : i)));
    if (semColunaContatos) {
      avisar("Conversa registrada. Falta rodar o SQL do Cérebro para ele medir o resultado desta fila.");
      return true;
    }
    const { error } = await supabase.from("insights").update({ contatos }).eq("id", insight.id);
    if (error) avisar("A conversa ficou registrada, mas não consegui guardar no insight.", "erro");
    return true;
  }

  useEffect(() => {
    carregar().then(() => {
      // /insights?fila=<id> (vindo do "O que ficou para trás"): já abre a fila do insight.
      const fila = new URLSearchParams(window.location.search).get("fila");
      if (fila) setFilaDe(fila);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!gerando) return;
    const t = setInterval(() => setFrase((f) => (f + 1) % FRASES_ESPERA.length), 4000);
    return () => clearInterval(t);
  }, [gerando]);

  async function gerar() {
    setGerando(true);
    setErro(null);
    setAviso(null);
    setFrase(0);
    const inicioDaRodada = new Date().toISOString();
    const { data, error } = await supabase.functions.invoke("assistente", {
      body: { modo: "insights", foco: foco === "tudo" ? null : foco },
    });
    setGerando(false);
    if (error) {
      setErro(await mensagemDeErro(error, "Não consegui gerar agora. Confira a internet e tente de novo."));
      return;
    }
    const n = Number(data?.insights_criados ?? 0);
    // A rodada nova substitui os antigos em que você não mexeu (vão para Arquivados; dá para voltar).
    let trocados = 0;
    if (n > 0) {
      const ids = substituidosPelaRodada(insights ?? [], inicioDaRodada);
      if (ids.length) {
        const { error: e2 } = await supabase.from("insights").update({ status: "arquivado", resolvido_em: new Date().toISOString() }).in("id", ids);
        if (!e2) trocados = ids.length;
      }
    }
    setAviso(
      n
        ? `${n} insights novos.${trocados ? ` Os ${trocados} antigos em que você não mexeu foram para Arquivados.` : ""} ${data?.resposta ?? ""}`
        : data?.resposta || "Nenhum insight novo desta vez."
    );
    setFiltro("todos");
    await carregar();
  }

  async function mudar(id: string, campos: Partial<Insight>) {
    const extra = campos.status ? { resolvido_em: campos.status === "novo" ? null : new Date().toISOString() } : {};
    const nova = (insights ?? []).map((i) => (i.id === id ? { ...i, ...campos, ...extra } : i));
    setInsights(nova);
    if (campos.status) medirResultados(nova);
    const { error } = await supabase.from("insights").update({ ...campos, ...extra }).eq("id", id);
    if (error) {
      setErro("Não consegui salvar. Tente de novo.");
      carregar();
    }
  }

  const ordenados = useMemo(() => ordenarInsights(insights ?? []), [insights]);
  const filtrados = ordenados.filter((i) => filtro === "todos" || i.categoria === filtro);
  const novos = filtrados.filter((i) => i.status === "novo");
  const resolvidos = filtrados.filter((i) => i.status !== "novo");
  const contagem = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of insights ?? []) if (i.status === "novo") m.set(i.categoria, (m.get(i.categoria) ?? 0) + 1);
    return m;
  }, [insights]);
  const totalNovos = Array.from(contagem.values()).reduce((s, n) => s + n, 0);
  const resumo = useMemo(() => resumoDosResultados(Array.from(resultados.values())), [resultados]);
  const insightDaFila = filaDe ? (insights ?? []).find((i) => i.id === filaDe) ?? null : null;

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-28">
      <div className="relative overflow-hidden rounded-[2rem] bg-gradient-to-br from-[#05302d] via-[#0b6b63] to-[#1fae9f] p-5 text-white shadow-[0_24px_50px_-24px_rgb(13_110_100/0.9)]">
        <span aria-hidden className="pointer-events-none absolute -right-10 -top-12 h-44 w-44 rounded-full bg-emerald-300/25 blur-2xl" />
        <span aria-hidden className="pointer-events-none absolute -bottom-16 -left-10 h-44 w-44 rounded-full bg-sky-300/20 blur-2xl" />
        <div className="relative flex items-center gap-2">
          <Brain size={22} />
          <h1 className="text-xl font-bold">Cérebro</h1>
        </div>
        <p className="relative mt-3 text-[13px] font-medium text-teal-100">Insights novos</p>
        <p className="relative whitespace-nowrap text-[1.75rem] font-black leading-tight tabular-nums">{insights === null ? "..." : totalNovos}</p>
        {insights !== null && totalNovos > 0 && (
          <div className="relative mt-2 flex flex-wrap gap-2">
            {[3, 2, 1].map((n) => {
              const qtd = insights.filter((i) => i.status === "novo" && Math.max(1, Math.min(3, i.impacto)) === n).length;
              if (!qtd) return null;
              return (
                <span key={n} className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 text-xs font-bold backdrop-blur">
                  {"🔥".repeat(n)} {qtd} {n === 3 ? "de alto impacto" : n === 2 ? "de impacto médio" : "de impacto menor"}
                </span>
              );
            })}
          </div>
        )}
        {resumo.insights > 0 && (
          <div className="relative mt-3 rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-teal-100">Resultado do que você fez</p>
            <p className="mt-0.5 text-sm font-semibold">
              {resumo.agendaram} de {resumo.pessoas} {resumo.pessoas === 1 ? "cliente marcou" : "clientes marcaram"}
              {resumo.faturado > 0 ? ` · ${formatCurrency(resumo.faturado)}` : ""}
            </p>
            <p className="text-[11px] text-white/80">
              Em {resumo.insights} {resumo.insights === 1 ? "insight" : "insights"}, contando 30 dias depois da ação.
            </p>
          </div>
        )}
        <p className="relative mt-3 text-sm text-white/90">
          Ideias para a Harmonize crescer, tiradas dos seus números e do que funciona no mercado. Cada uma vem com o próximo passo.
        </p>
        {!somenteLeitura && (
          <div className="relative mt-4 space-y-2">
            <select
              value={foco}
              onChange={(e) => setFoco(e.target.value)}
              disabled={gerando}
              className="w-full rounded-xl border-0 bg-white/20 px-3 py-2 text-sm text-white [&>option]:text-neutral-900"
            >
              <option value="tudo">Olhar tudo</option>
              {CATEGORIAS_INSIGHT.map((c) => (
                <option key={c.id} value={c.id}>
                  Foco em {c.rotulo.toLowerCase()}
                </option>
              ))}
            </select>
            <button
              onClick={gerar}
              disabled={gerando}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-white px-4 py-3 text-sm font-semibold text-brand-teal-dark disabled:opacity-80"
            >
              <Sparkles size={16} className={gerando ? "animate-pulse" : ""} />
              {gerando ? FRASES_ESPERA[frase] : "Gerar novos insights"}
            </button>
            {gerando && <p className="text-center text-xs text-white/80">Leva perto de um minuto. Pode deixar a tela aberta.</p>}
          </div>
        )}
      </div>

      {erro && <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{erro}</p>}
      {semColunaContatos && !somenteLeitura && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Falta rodar o SQL do Cérebro: a fila funciona, mas o resultado só conta pelo "Fiz".
        </p>
      )}

      <RankingClientes lista={ranking} erro={rankingErro} somenteLeitura={somenteLeitura} />
      <SaudeClientes lista={saude} erro={saudeErro} hoje={hoje} somenteLeitura={somenteLeitura} />
      <TravasConversas hoje={hoje} />
      {!somenteLeitura && !gerando && novos.length > 0 && novos.every((i) => atualizacoes.get(i.id)?.desatualizado) && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
          Seus insights têm mais de uma semana. Toque em "Gerar novos insights" para a leitura de hoje; os antigos em que você não mexeu vão para Arquivados.
        </div>
      )}
      {aviso && <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{aviso}</p>}

      {insights && insights.length > 0 && (
        <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
          <button
            onClick={() => setFiltro("todos")}
            className={`flex-shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium ${filtro === "todos" ? "border-brand-teal bg-brand-teal text-white" : "border-neutral-200 bg-white text-neutral-600"}`}
          >
            Todos {totalNovos ? `(${totalNovos})` : ""}
          </button>
          {CATEGORIAS_INSIGHT.map((c) => (
            <button
              key={c.id}
              onClick={() => setFiltro(c.id)}
              className={`flex-shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium ${filtro === c.id ? "border-brand-teal bg-brand-teal text-white" : "border-neutral-200 bg-white text-neutral-600"}`}
            >
              {c.emoji} {c.rotulo} {contagem.get(c.id) ? `(${contagem.get(c.id)})` : ""}
            </button>
          ))}
        </div>
      )}

      {insights === null && <p className="py-10 text-center text-sm text-neutral-400">Carregando...</p>}

      {insights && insights.length === 0 && !gerando && (
        <div className="rounded-2xl border border-dashed border-neutral-300 bg-white p-6 text-center">
          <p className="text-3xl">🧠</p>
          <p className="mt-2 text-sm font-medium text-neutral-800">Nenhum insight ainda</p>
          <p className="mt-1 text-sm text-neutral-500">Toque em "Gerar novos insights" para a primeira rodada.</p>
        </div>
      )}

      <div className="space-y-3">
        {novos.map((i) => (
          <CartaoInsight key={i.id} insight={i} nomes={nomes} onMudar={mudar} somenteLeitura={somenteLeitura} resultado={resultados.get(i.id) ?? null} onFila={() => setFilaDe(i.id)} atualizacao={atualizacoes.get(i.id) ?? null} hoje={hoje} />
        ))}
      </div>

      {insights && insights.length > 0 && novos.length === 0 && (
        <p className="py-4 text-center text-sm text-neutral-500">Nada pendente aqui. Gere uma rodada nova quando quiser.</p>
      )}

      {resolvidos.length > 0 && (
        <div>
          <button onClick={() => setVerFeitos((v) => !v)} className="flex w-full items-center justify-center gap-1 py-2 text-xs font-medium text-neutral-500">
            {verFeitos ? "Esconder" : "Ver"} feitos e arquivados ({resolvidos.length}) {verFeitos ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {verFeitos && (
            <div className="mt-2 space-y-3">
              {resolvidos.map((i) => (
                <CartaoInsight key={i.id} insight={i} nomes={nomes} onMudar={mudar} somenteLeitura={somenteLeitura} resultado={resultados.get(i.id) ?? null} onFila={() => setFilaDe(i.id)} atualizacao={atualizacoes.get(i.id) ?? null} hoje={hoje} />
              ))}
            </div>
          )}
        </div>
      )}

      {insightDaFila && (
        <FilaInsight
          titulo={insightDaFila.titulo}
          acao={insightDaFila.acao}
          clientes={insightDaFila.client_ids
            .filter((id) => {
              const sit = atualizacoes.get(insightDaFila.id)?.clientes.find((c) => c.clientId === id);
              // Quem já marcou atendimento depois do insight sai da fila.
              return sit?.mudanca !== "marcou";
            })
            .map((id) => clientes.get(id))
            .filter((c): c is ClienteFila => !!c)}
          contatos={insightDaFila.contatos ?? {}}
          podeMarcarFeito={insightDaFila.status === "novo"}
          onContato={(c, como) => registrarContatoDaFila(insightDaFila, c, como)}
          onMarcarFeito={() => mudar(insightDaFila.id, { status: "feito" })}
          onFechar={() => {
            setFilaDe(null);
            medirResultados(insights ?? []);
          }}
        />
      )}
    </div>
  );
}
