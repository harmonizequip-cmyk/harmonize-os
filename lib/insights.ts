// Cérebro (tela /insights): categorias e ordem dos insights gerados pela IA.

export type CategoriaInsight = "prospeccao" | "relacionamento" | "vendas" | "financeiro" | "agenda" | "marketing" | "operacao";

export interface Insight {
  id: string;
  categoria: CategoriaInsight;
  titulo: string;
  texto: string;
  acao: string | null;
  evidencia: string | null;
  impacto: number;
  client_ids: string[];
  status: "novo" | "feito" | "arquivado";
  util: boolean | null;
  created_at: string;
  resolvido_em?: string | null;
  /** Quem foi chamada pela fila (client_id -> hora ISO); null antes do SQL de 03/12/2026. */
  contatos?: Record<string, string> | null;
}

export const CATEGORIAS_INSIGHT: { id: CategoriaInsight; rotulo: string; emoji: string; cor: string }[] = [
  { id: "prospeccao", rotulo: "Prospecção", emoji: "🎯", cor: "bg-sky-50 text-sky-700 border-sky-200" },
  { id: "relacionamento", rotulo: "Relacionamento", emoji: "🤝", cor: "bg-rose-50 text-rose-700 border-rose-200" },
  { id: "vendas", rotulo: "Vendas", emoji: "💎", cor: "bg-violet-50 text-violet-700 border-violet-200" },
  { id: "financeiro", rotulo: "Financeiro", emoji: "💰", cor: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  { id: "agenda", rotulo: "Agenda", emoji: "📅", cor: "bg-amber-50 text-amber-700 border-amber-200" },
  { id: "marketing", rotulo: "Marketing", emoji: "📣", cor: "bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200" },
  { id: "operacao", rotulo: "Operação", emoji: "⚙️", cor: "bg-neutral-100 text-neutral-700 border-neutral-200" },
];

export function categoriaInfo(id: string) {
  return CATEGORIAS_INSIGHT.find((c) => c.id === id) ?? CATEGORIAS_INSIGHT[CATEGORIAS_INSIGHT.length - 1];
}

/** Novos primeiro (maior impacto, depois mais recente); feitos e arquivados no fim. */
export function ordenarInsights(lista: Insight[]): Insight[] {
  const peso = { novo: 0, feito: 1, arquivado: 2 } as const;
  return [...lista].sort(
    (a, b) =>
      peso[a.status] - peso[b.status] ||
      (a.status === "novo" ? b.impacto - a.impacto : 0) ||
      b.created_at.localeCompare(a.created_at)
  );
}

/** Pergunta para aprofundar um insight no assistente. */
export function perguntaParaAprofundar(i: Pick<Insight, "titulo" | "acao">): string {
  return `Quero colocar em prática este insight: "${i.titulo}". ${i.acao ? `Próximo passo sugerido: ${i.acao}` : ""} Me ajude a executar agora, com os dados e as mensagens prontas.`
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

/**
 * Modelo de mensagem da fila do insight (Cérebro 3.5): aproveita o texto entre
 * aspas do "próximo passo", trocando a saudação que vier nele por {saudacao}.
 * Sem texto entre aspas, começa só com a saudação para o dono completar.
 */
export function modeloDaAcao(acao: string | null | undefined): string {
  const t = (acao ?? "").replace(/\s+/g, " ");
  const aspas = Array.from(t.matchAll(/["“]([^"”]{25,})["”]/g)).map((m) => m[1].trim());
  if (!aspas.length) return "{saudacao} Tudo bem? ";
  let msg = aspas.sort((a, b) => b.length - a.length)[0];
  // Tira "Oi", "Olá", "Olá, Dra. Fulana!" ou "Oi [nome]," do começo.
  msg = msg.replace(/^(oi|ol[áa]|bom dia|boa tarde|boa noite)(?=[\s,!])[,\s]*(\[[^\]]*\]|[^!,?]{0,40})?[!,]\s*/i, "");
  // Variáveis soltas que a IA às vezes escreve viram texto comum.
  msg = msg.replace(/\[[^\]]*\]/g, "").replace(/[{}]/g, "").replace(/\s{2,}/g, " ").trim();
  if (!msg) return "{saudacao} Tudo bem? ";
  return `{saudacao} ${msg.charAt(0).toLocaleUpperCase("pt-BR")}${msg.slice(1)}`.slice(0, 1200);
}
