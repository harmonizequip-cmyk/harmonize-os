"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { ehEspacoPessoal } from "@/lib/espaco";
import { ArrowLeft, Banknote, Brain, CalendarDays, ChevronRight, Sparkles, Gift, MapPin, CalendarHeart, CalendarPlus, ClipboardList, KeyRound, ListChecks, type LucideIcon, Megaphone, Mic, Plus, Tag, Target, UserPlus, Wallet, X } from "lucide-react";
import { IconeChip, type CorVisual } from "@/components/ui/Visual";
import { createClient } from "@/lib/supabase/client";
import { abrirAnotarInteresse } from "@/lib/lista-espera";
import dynamic from "next/dynamic";
import Link from "next/link";

// Os modais do "+" só carregam quando abrem: o botão está em todas as telas, e importá-los
// direto mandava umas 5 mil linhas (a calculadora sozinha tem 2 mil) para cada página.
const NovaTarefaModal = dynamic(() => import("@/app/(app)/funil/NovaTarefaModal"), { ssr: false });
const NovoLeadModal = dynamic(() => import("@/app/(app)/funil/NovoLeadModal"), { ssr: false });
const NovoLancamentoModal = dynamic(() => import("@/app/(app)/financeiro/NovoLancamentoModal"), { ssr: false });
const NovoEventoModal = dynamic(() => import("@/app/(app)/agenda/NovoEventoModal"), { ssr: false });
const ReservarHiproModal = dynamic(() => import("@/app/(app)/agenda/ReservarHiproModal"), { ssr: false });
const CalculadoraLocacaoModal = dynamic(() => import("@/components/CalculadoraLocacaoModal"), { ssr: false });
const TabelaPrecosModal = dynamic(() => import("@/components/TabelaPrecosModal"), { ssr: false });
const ArteIndicacaoModal = dynamic(() => import("@/components/ArteIndicacaoModal"), { ssr: false });
const ReceberPagamentoModal = dynamic(() => import("@/components/ReceberPagamentoModal"), { ssr: false });
import type { PricingConfig } from "@/lib/rental-pricing";

interface ClientOption {
  id: string;
  name: string;
  whatsapp?: string | null;
  // Usado só pela CalculadoraLocacaoModal (mode "create"), pra decidir se
  // oferece "cobrar taxa de reserva agora": parceiro nunca paga, é a
  // mesma regra do gatilho do banco (calendar_events_definir_taxa).
  parceiro?: boolean | null;
}

interface CategoryOption {
  id: string;
  name: string;
  type: "entrada" | "saida";
}

interface EquipmentOption {
  id: string;
  code: string;
  name: string;
}

type ActionKey =
  | "tarefa"
  | "lancamento"
  | "lead"
  | "evento"
  | "locacao"
  | "locacao_disparos"
  | "receber"
  | "despesa_voz"
  | "tabela"
  | "indicacao_arte"
  | "planejador"
  | "acesso_planejador"
  | "campanha"
  | "oferecer_datas"
  | "interesse_data";

// Cada atalho aponta pro módulo de permissão que já governa a tela
// equivalente (mesma regra que Sidebar/BottomNav usam), pra um funcionário
// sem aquele acesso não ver a opção aqui também.
// Ícone e cor de cada atalho (padrão visual: ícone em quadradinho, sem emoji).
const VISUAL_ACAO: Record<ActionKey, { icone: LucideIcon; cor: CorVisual }> = {
  receber: { icone: Banknote, cor: "verde" },
  locacao: { icone: CalendarPlus, cor: "teal" },
  locacao_disparos: { icone: Target, cor: "teal" },
  evento: { icone: CalendarDays, cor: "azul" },
  planejador: { icone: ClipboardList, cor: "roxo" },
  acesso_planejador: { icone: KeyRound, cor: "roxo" },
  lancamento: { icone: Wallet, cor: "ambar" },
  despesa_voz: { icone: Mic, cor: "ambar" },
  lead: { icone: UserPlus, cor: "rosa" },
  tarefa: { icone: ListChecks, cor: "verde" },
  tabela: { icone: Tag, cor: "roxo" },
  indicacao_arte: { icone: Gift, cor: "ambar" },
  campanha: { icone: Megaphone, cor: "rosa" },
  oferecer_datas: { icone: MapPin, cor: "teal" },
  interesse_data: { icone: CalendarHeart, cor: "teal" },
};

// Em grupos e em blocos de duas colunas, como o Menu (pedido do dono,
// 17/10/2026). Receber pagamento, o mais usado, vem em destaque no topo.
const GRUPOS_ACAO = ["Agenda", "Dinheiro", "Clientes"] as const;
const ACTIONS: { key: ActionKey; label: string; dica: string; emoji: string; module: string; grupo: (typeof GRUPOS_ACAO)[number] | "destaque" }[] = [
  { key: "receber", label: "Receber pagamento", dica: "Aluguel ou taxa de reserva", emoji: "💵", module: "financeiro", grupo: "destaque" },
  // Pedido 1 da auditoria: lançar disparos direto pelo "+", sem entrar na
  // ficha do cliente. Nomes escolhidos pra não se confundirem entre si.
  { key: "locacao", label: "Reservar data", dica: "Sem disparos ainda", emoji: "📦", module: "agenda", grupo: "Agenda" },
  { key: "locacao_disparos", label: "Lançar locação", dica: "Com os disparos", emoji: "🎯", module: "agenda", grupo: "Agenda" },
  { key: "evento", label: "Evento", dica: "Na agenda", emoji: "📅", module: "agenda", grupo: "Agenda" },
  { key: "interesse_data", label: "Anotar interesse", dica: "Lista de espera", emoji: "💗", module: "agenda", grupo: "Agenda" },
  { key: "oferecer_datas", label: "Oferecer datas livres", dica: "Para quem está perto", emoji: "📍", module: "agenda", grupo: "Agenda" },
  { key: "planejador", label: "Planejamento", dica: "Planejador HIPRO", emoji: "📋", module: "agenda", grupo: "Agenda" },
  { key: "lancamento", label: "Lançamento", dica: "Entrada ou saída", emoji: "💰", module: "financeiro", grupo: "Dinheiro" },
  { key: "despesa_voz", label: "Despesa por voz", dica: "Fale o gasto", emoji: "🎙️", module: "financeiro", grupo: "Dinheiro" },
  { key: "lead", label: "Novo lead", dica: "Ou cliente", emoji: "🧲", module: "clientes", grupo: "Clientes" },
  { key: "tarefa", label: "Tarefa", dica: "Lembrete com data", emoji: "🗒️", module: "clientes", grupo: "Clientes" },
  { key: "tabela", label: "Tabela de preços", dica: "Arte para mandar", emoji: "🏷️", module: "clientes", grupo: "Clientes" },
  { key: "indicacao_arte", label: "Indique e ganhe", dica: "Artes da indicação", emoji: "🎁", module: "clientes", grupo: "Clientes" },
  { key: "acesso_planejador", label: "Formulário do Planejador", dica: "Acesso da cliente", emoji: "🔑", module: "configuracoes", grupo: "Clientes" },
  { key: "campanha", label: "Campanha", dica: "Arte + mensagem, um a um", emoji: "📣", module: "clientes", grupo: "Clientes" },
];

// Botão "+" único, disponível em toda tela (fica no layout, não em cada
// página). Reaproveita os mesmos formulários que já existem em Funil,
// Financeiro e Agenda — não duplica lógica de criação, só dá um atalho pra
// abrir qualquer um deles de onde a pessoa estiver.
export default function QuickActionsButton({
  permissions,
  isAdmin,
  pricingConfig,
  reservationFee,
  podeIA = false,
}: {
  permissions: Record<string, boolean>;
  isAdmin: boolean;
  /** Assistente e Cérebro entram no leque (quem abre o Dashboard). */
  podeIA?: boolean;
  pricingConfig?: PricingConfig;
  reservationFee?: number;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const supabase = createClient();
  const [menuOpen, setMenuOpen] = useState(false);
  // Leque do "+" (pedido do dono, 15/12/2026): um botão só no canto; tocar
  // abre Receber pagamento, Assistente, Cérebro e Todas as ações, e nada
  // fica cobrindo o texto dos cartões.
  const [leque, setLeque] = useState(false);
  const [gaveta, setGaveta] = useState<string | null>(null);
  const [activeModal, setActiveModal] = useState<ActionKey | null>(null);
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [equipments, setEquipments] = useState<EquipmentOption[]>([]);

  const visibleActions = ACTIONS.filter((a) => isAdmin || permissions?.[a.module]);

  // Busca clientes, categorias e equipamentos de novo a cada vez que o menu
  // abre, em vez de guardar em cache — assim os dropdowns (tarefa,
  // lançamento, evento, locação) sempre refletem um lead ou equipamento
  // recém-criado em outra tela, sem depender de recarregar a página inteira.
  async function openMenu() {
    setMenuOpen(true);
    const [clientsRes, categoriesRes, equipmentsRes] = await Promise.all([
      supabase.from("clients").select("id, name, city, whatsapp, parceiro, isento_taxa").order("name"),
      supabase.from("categories").select("*").eq("scope", "harmonize").order("name"),
      supabase.from("equipments").select("id, code, name").order("code"),
    ]);
    // Para a Calculadora e a reserva, isenta da taxa vale como parceiro.
    setClients(((clientsRes.data ?? []) as any[]).map((c) => ({ ...c, parceiro: !!(c.parceiro || c.isento_taxa) })));
    setCategories(categoriesRes.data ?? []);
    setEquipments(equipmentsRes.data ?? []);
  }

  // Atalho do ícone do app (manifest): /qualquer-tela?acao=receber abre direto
  // a janela pedida. O parâmetro sai da barra de endereço logo depois, para
  // um recarregar não abrir de novo.
  useEffect(() => {
    const url = new URL(window.location.href);
    const acao = url.searchParams.get("acao") as ActionKey | null;
    if (!acao || !visibleActions.some((a) => a.key === acao)) return;
    url.searchParams.delete("acao");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    openMenu().then(() => {
      setMenuOpen(false);
      setActiveModal(acao);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setLeque(false);
  }, [pathname]);

  // Fechar o leque volta para as gavetas.
  useEffect(() => {
    if (!leque) setGaveta(null);
  }, [leque]);

  useEffect(() => {
    if (!leque) return;
    const fechar = (e: KeyboardEvent) => e.key === "Escape" && setLeque(false);
    window.addEventListener("keydown", fechar);
    return () => window.removeEventListener("keydown", fechar);
  }, [leque]);

  function handlePick(key: ActionKey) {
    setMenuOpen(false);
    setLeque(false);
    // O planejador é uma tela, não uma janela.
    if (key === "planejador") {
      router.push("/planejador/novo");
      return;
    }
    // Campanhas também é tela: abre a lista (criar ou continuar enviando).
    if (key === "acesso_planejador") {
      setMenuOpen(false);
      router.push("/planejador/acessos?acao=formulario");
      return;
    }
    if (key === "interesse_data") {
      setMenuOpen(false);
      abrirAnotarInteresse();
      return;
    }
    if (key === "oferecer_datas") {
      setMenuOpen(false);
      router.push("/agenda/encaixe");
      return;
    }
    if (key === "campanha") {
      router.push("/campanhas");
      return;
    }
    setActiveModal(key);
  }

  function handleCreated() {
    setActiveModal(null);
    router.refresh();
  }

  if (visibleActions.length === 0) return null;

  // Leque em gavetas (pedido do dono, 15/12/2026: "um macro, depois um
  // micro", nada de tudo de uma vez). O primeiro toque mostra as gavetas;
  // tocar numa gaveta troca o leque pelo que tem dentro dela, com "Voltar".
  // Itens de cima para baixo (o último fica mais perto do "+").
  type ItemLeque = { id: string; rotulo: string; Icone: LucideIcon; cor: string; href?: string; acao?: () => void; gaveta?: boolean };
  const tem = (k: ActionKey) => visibleActions.some((a) => a.key === k);
  const ROTULO_LEQUE: Partial<Record<ActionKey, string>> = {
    locacao: "Agendar cliente",
    locacao_disparos: "Lançar locação com disparos",
    acesso_planejador: "Link do formulário",
    oferecer_datas: "Oferecer datas livres",
    planejador: "Novo planejamento",
    lancamento: "Lançamento",
  };
  const COR_ICONE: Record<CorVisual, string> = {
    verde: "bg-white text-emerald-600",
    teal: "bg-white text-teal-700",
    azul: "bg-white text-sky-600",
    roxo: "bg-white text-violet-600",
    ambar: "bg-white text-amber-600",
    rosa: "bg-white text-rose-600",
  } as Record<CorVisual, string>;
  const acaoLeque = (k: ActionKey): ItemLeque => ({
    id: k,
    rotulo: ROTULO_LEQUE[k] ?? ACTIONS.find((a) => a.key === k)?.label ?? k,
    Icone: VISUAL_ACAO[k].icone,
    cor: COR_ICONE[VISUAL_ACAO[k].cor] ?? "bg-white text-neutral-700",
    acao: () => handlePick(k),
  });
  const GAVETAS: { id: string; rotulo: string; Icone: LucideIcon; cor: string; itens: ItemLeque[] }[] = [
    {
      id: "ia",
      rotulo: "Assistente e Cérebro",
      Icone: Sparkles,
      cor: "bg-violet-100 text-violet-700",
      itens: podeIA
        ? [
            ...(pathname.startsWith("/insights") ? [] : [{ id: "cerebro", rotulo: "Cérebro", Icone: Brain, cor: "bg-violet-100 text-violet-700", href: "/insights" }]),
            { id: "assistente", rotulo: "Assistente", Icone: Sparkles, cor: "bg-teal-100 text-teal-800", href: "/assistente" },
          ]
        : [],
    },
    {
      id: "clientes",
      rotulo: "Clientes",
      Icone: UserPlus,
      cor: "bg-rose-100 text-rose-700",
      itens: (["campanha", "indicacao_arte", "tabela", "acesso_planejador", "tarefa", "lead"] as ActionKey[]).filter(tem).map(acaoLeque),
    },
    {
      id: "dinheiro",
      rotulo: "Dinheiro",
      Icone: Wallet,
      cor: "bg-amber-100 text-amber-700",
      itens: (["despesa_voz", "lancamento", "receber"] as ActionKey[]).filter(tem).map(acaoLeque),
    },
    {
      id: "agenda",
      rotulo: "Agenda",
      Icone: CalendarDays,
      cor: "bg-teal-100 text-teal-800",
      itens: (["planejador", "oferecer_datas", "interesse_data", "evento", "locacao_disparos", "locacao"] as ActionKey[]).filter(tem).map(acaoLeque),
    },
  ].filter((g) => g.itens.length > 0);
  const gavetaAberta = GAVETAS.find((g) => g.id === gaveta) ?? null;
  const itensLeque: ItemLeque[] = gavetaAberta
    ? [
        { id: "voltar", rotulo: "Voltar", Icone: ArrowLeft, cor: "bg-neutral-100 text-neutral-600", acao: () => setGaveta(null) },
        ...gavetaAberta.itens,
      ]
    : [
        ...GAVETAS.map((g) => ({ id: g.id, rotulo: g.rotulo, Icone: g.Icone, cor: g.cor, gaveta: true, acao: () => setGaveta(g.id) })),
        // O mais usado fica sempre a um toque, fora das gavetas.
        ...(tem("receber")
          ? [{ id: "receber-direto", rotulo: "Receber pagamento", Icone: Banknote, cor: "bg-emerald-500 text-white", acao: () => handlePick("receber") }]
          : []),
      ];

  // No espaço Pessoal o "+" é da Harmonize e não aparece (cada tela pessoal tem o próprio botão).
  if (ehEspacoPessoal(pathname)) return null;
  // Na tela do assistente o "+" ficaria em cima do campo de pergunta.
  if (pathname.startsWith("/assistente")) return null;

  return (
    <>
      {/* Fundo do leque: tocar fora fecha. */}
      <div
        aria-hidden
        onClick={() => setLeque(false)}
        className={`fixed inset-0 z-30 bg-black/30 transition-opacity duration-200 ${leque ? "opacity-100" : "pointer-events-none opacity-0"}`}
      />
      <div
        role="menu"
        aria-hidden={!leque}
        className={`fixed bottom-[9.25rem] right-4 z-40 flex flex-col items-end gap-3 md:bottom-[5.75rem] ${leque ? "" : "pointer-events-none"}`}
      >
        {leque &&
          itensLeque.map((item, i) => {
            // Cada item nasce pequeno perto do "+" e cresce com um leve salto,
            // um depois do outro; trocar de gaveta refaz a animação.
            const atraso = (itensLeque.length - 1 - i) * 55;
            const classe = "leque-item flex origin-bottom-right items-center gap-3";
            const conteudo = (
              <>
                <span
                  className={`rounded-full px-3 py-1.5 text-sm font-semibold shadow-md ${
                    item.gaveta ? "bg-white text-neutral-900" : "bg-white text-neutral-800"
                  }`}
                >
                  {item.rotulo}
                  {item.gaveta && <ChevronRight size={14} className="ml-1 inline-block align-[-2px] text-neutral-400" />}
                </span>
                <span
                  className={`flex items-center justify-center rounded-full shadow-lg ${item.cor} ${item.gaveta ? "h-14 w-14" : "mx-1 h-12 w-12"}`}
                >
                  <item.Icone size={item.gaveta ? 26 : 22} strokeWidth={2} />
                </span>
              </>
            );
            const chave = `${gaveta ?? "raiz"}-${item.id}`;
            return item.href ? (
              <Link
                key={chave}
                href={item.href}
                role="menuitem"
                onClick={() => setLeque(false)}
                className={classe}
                style={{ animationDelay: `${atraso}ms` }}
              >
                {conteudo}
              </Link>
            ) : (
              <button
                key={chave}
                type="button"
                role="menuitem"
                onClick={item.acao}
                className={classe}
                style={{ animationDelay: `${atraso}ms` }}
              >
                {conteudo}
              </button>
            );
          })}
      </div>
      <button
        onClick={() => setLeque((v) => !v)}
        aria-label={leque ? "Fechar atalhos" : "Abrir atalhos"}
        aria-expanded={leque}
        className={`fixed bottom-20 right-4 flex h-14 w-14 items-center justify-center rounded-full bg-brand-gradient text-white shadow-glow-teal transition hover:brightness-110 active:scale-95 md:bottom-6 ${
          leque ? "z-40" : "z-20"
        }`}
      >
        <Plus size={26} strokeWidth={2} className={`transition-transform duration-200 ${leque ? "rotate-45" : ""}`} />
      </button>

      {menuOpen && (
        <div
          className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center"
          onClick={() => setMenuOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-t-3xl bg-neutral-50/95 p-4 pb-6 shadow-2xl backdrop-blur-2xl sm:rounded-3xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-neutral-300" />
            <div className="mb-2 flex items-center justify-between px-1">
              <p className="text-base font-bold text-neutral-900">Criar</p>
              <button
                onClick={() => setMenuOpen(false)}
                aria-label="Fechar menu"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-100"
              >
                <X size={16} strokeWidth={1.75} />
              </button>
            </div>
            <div className="max-h-[78dvh] space-y-3 overflow-y-auto">
              {visibleActions
                .filter((a) => a.grupo === "destaque")
                .map((a) => (
                  <button
                    key={a.key}
                    onClick={() => handlePick(a.key)}
                    className="flex w-full items-center gap-3 rounded-2xl bg-gradient-to-br from-teal-500 to-teal-400 px-4 py-3 text-left text-white shadow-glow-teal active:scale-[0.99]"
                  >
                    <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-white/20">
                      {(() => {
                        const I = VISUAL_ACAO[a.key].icone;
                        return <I size={20} />;
                      })()}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[15px] font-bold leading-tight">{a.label}</span>
                      <span className="block text-xs text-white/85">{a.dica}</span>
                    </span>
                  </button>
                ))}
              {GRUPOS_ACAO.map((g) => {
                const itens = visibleActions.filter((a) => a.grupo === g);
                if (!itens.length) return null;
                return (
                  <section key={g}>
                    <p className="mb-1.5 px-1 text-[10px] font-bold uppercase tracking-[0.14em] text-neutral-400">{g}</p>
                    <div className="grid grid-cols-2 gap-2">
                      {itens.map((a) => (
                        <button
                          key={a.key}
                          onClick={() => handlePick(a.key)}
                          className="flex items-center gap-2 rounded-2xl bg-white px-2.5 py-2.5 text-left shadow-[0_8px_20px_-16px_rgb(15_23_42/0.25)] ring-1 ring-slate-200/70 transition active:bg-neutral-50"
                        >
                          <IconeChip icone={VISUAL_ACAO[a.key].icone} cor={VISUAL_ACAO[a.key].cor} tamanho="sm" />
                          <span className="min-w-0">
                            <span className="block text-[13.5px] font-semibold leading-tight text-neutral-800">{a.label}</span>
                            <span className="block truncate text-[11px] leading-tight text-neutral-500">{a.dica}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {activeModal === "tarefa" && (
        <NovaTarefaModal leads={clients} onClose={() => setActiveModal(null)} onCreated={handleCreated} />
      )}
      {activeModal === "receber" && <ReceberPagamentoModal onClose={() => setActiveModal(null)} />}
      {activeModal === "lead" && <NovoLeadModal onClose={() => setActiveModal(null)} onCreated={handleCreated} />}
      {activeModal === "lancamento" && (
        <NovoLancamentoModal
          categories={categories}
          clients={clients}
          onClose={() => setActiveModal(null)}
          onCreated={handleCreated}
        />
      )}
      {activeModal === "despesa_voz" && (
        <NovoLancamentoModal
          categories={categories}
          clients={clients}
          porVoz
          onClose={() => setActiveModal(null)}
          onCreated={handleCreated}
        />
      )}
      {activeModal === "evento" && (
        <NovoEventoModal clients={clients} onClose={() => setActiveModal(null)} onCreated={handleCreated} />
      )}
      {activeModal === "locacao" && (
        <ReservarHiproModal
          clients={clients}
          equipments={equipments}
          onClose={() => setActiveModal(null)}
          onCreated={handleCreated}
        />
      )}
      {activeModal === "tabela" && <TabelaPrecosModal onClose={() => setActiveModal(null)} />}
      {activeModal === "indicacao_arte" && <ArteIndicacaoModal onClose={() => setActiveModal(null)} />}
      {activeModal === "locacao_disparos" && (
        <CalculadoraLocacaoModal
          mode={{ kind: "create", clients, equipments }}
          pricingConfig={pricingConfig}
          reservationFee={reservationFee}
          onClose={() => setActiveModal(null)}
          onDone={handleCreated}
        />
      )}
    </>
  );
}
