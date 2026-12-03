// Conferência automática das mensagens para cliente (neurovendas, fase 1, 03/12/2026).
// Regras do "GUIA MESTRE DE NEUROVENDAS" (Partes 2, 3 e 5) e da camada Harmonize que
// dá para conferir sem IA: tamanho, emojis, travessão, pergunta no fim, palavras
// proibidas, menção a sistema ou IA, variáveis e números novos numa reescrita.
// "erro" = a IA reescreve antes de entregar; "aviso" = aparece para o Eder decidir.
//
// CÓPIA EXATA em supabase/functions/assistente/validar-mensagem.ts (a Edge Function
// não enxerga lib/). O teste lib/validar-mensagem.test.ts confere que as duas são iguais.

export type NivelChecagem = "erro" | "aviso";

export interface Checagem {
  id: string;
  ok: boolean;
  nivel: NivelChecagem;
  texto: string;
}

export interface OpcoesValidacao {
  /** Limite de caracteres (padrão 600). */
  limite?: number;
  /** Variáveis aceitas, sem chaves. null = texto final: nenhuma chave pode sobrar. */
  variaveis?: string[] | null;
  /** Texto original numa reescrita: números que não estavam nele viram erro. */
  original?: string;
}

const LETRA = "\\p{L}";
const palavra = (p: string) => new RegExp(`(?<![${LETRA}])${p}(?![${LETRA}])`, "iu");

// Parte 3 do guia ("Palavras e expressões que atrapalham") e a camada Harmonize.
export const EXPRESSOES_PROIBIDAS: [string, RegExp][] = [
  ["imperdível", palavra("imperd[ií]ve(?:l|is)")],
  ["última chance", palavra("[uú]ltima chance")],
  ["você não pode perder", palavra("(?:voc[eê] )?n[aã]o pode perder")],
  ["corra", palavra("corra")],
  ["garanta já", palavra("garanta j[aá]")],
  ["dinheiro fácil", palavra("dinheiro f[aá]cil")],
  ["lucro garantido", palavra("lucro garantido")],
  ["faturamento garantido", palavra("faturamento garantido")],
  ["resultado garantido", palavra("resultados? garantidos?")],
  ["oportunidade única", palavra("oportunidade [uú]nica")],
  ["método infalível", palavra("m[eé]todo infal[ií]vel")],
  ["vai ficar de fora", palavra("(?:vai )?ficar de fora")],
  ["você sumiu", palavra("(?:voc[eê] )?sumiu")],
  ["só hoje", palavra("s[oó] hoje")],
];

// Camada Harmonize: nunca contar que a mensagem vem de IA ou que os números dela são acompanhados.
export const BASTIDORES: [string, RegExp][] = [
  ["IA", /(?<![\p{L}])IA(?![\p{L}])/u],
  ["inteligência artificial", palavra("intelig[eê]ncia artificial")],
  ["sistema", palavra("sistema")],
  ["Cérebro", palavra("c[eé]rebro")],
  ["relatório", palavra("relat[oó]rio")],
  ["percebi que", palavra("percebi que")],
  ["monitorar", palavra("monitora(?:r|ndo|do|da|mos)?")],
];

// Siglas que podem ficar em maiúsculas.
const SIGLAS = new Set(["HIPRO", "PIX", "FPS", "CNPJ", "CPF", "OK", "WHATSAPP", "SMAS", "VIP"]);

export function contarEmojis(texto: string): number {
  return (texto.match(/\p{Extended_Pictographic}/gu) ?? []).length;
}

/** Números citados (datas, valores, percentuais), normalizados. */
export function numerosDoTexto(texto: string): string[] {
  const semVariaveis = texto.replace(/\{[a-z_]+\}/g, " ");
  return (semVariaveis.match(/\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\d+(?:[.,]\d+)*/g) ?? []).map((n) =>
    n.includes("/") ? n.split("/").map((p) => String(Number(p))).join("/") : String(Number(n.replace(/\./g, "").replace(",", ".")))
  );
}

export function validarMensagem(texto: string, op: OpcoesValidacao = {}): Checagem[] {
  const limite = op.limite ?? 600;
  const t = texto.trim();
  const out: Checagem[] = [];
  const add = (id: string, ok: boolean, nivel: NivelChecagem, txt: string) => out.push({ id, ok, nivel, texto: txt });

  add("vazio", t.length > 0, "erro", t.length > 0 ? "Tem texto" : "Mensagem vazia");

  add("tamanho", t.length <= limite, "erro", t.length <= limite ? `Até ${limite} caracteres (${t.length})` : `Passou de ${limite} caracteres (${t.length})`);

  const emojis = contarEmojis(t);
  add("emojis", emojis <= 2, "erro", emojis <= 2 ? "No máximo 2 emojis" : `${emojis} emojis (máximo 2)`);

  const travessao = /[—–]/.test(t);
  add("travessao", !travessao, "erro", travessao ? "Tem travessão" : "Sem travessão");

  const proibidas = EXPRESSOES_PROIBIDAS.filter(([, re]) => re.test(t)).map(([n]) => n);
  add("proibidas", proibidas.length === 0, "erro", proibidas.length ? `Expressão de propaganda: ${proibidas.join(", ")}` : "Sem expressão de propaganda");

  const bastidor = BASTIDORES.filter(([, re]) => re.test(t)).map(([n]) => n);
  add("bastidores", bastidor.length === 0, "erro", bastidor.length ? `Fala dos bastidores: ${bastidor.join(", ")}` : "Não cita sistema, IA nem acompanhamento");

  // Variáveis
  const chaves = [...t.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);
  const abre = (t.match(/\{/g) ?? []).length;
  const fecha = (t.match(/\}/g) ?? []).length;
  const colchete = /\[[^\]]+\]/.test(t);
  if (op.variaveis === null) {
    const sobrou = chaves.length > 0 || abre !== fecha || colchete;
    add("variaveis", !sobrou, "erro", sobrou ? "Sobrou campo para preencher ({...} ou [...])" : "Nenhum campo sem preencher");
  } else {
    const aceitas = new Set(op.variaveis ?? []);
    const erradas = chaves.filter((c) => !aceitas.has(c));
    const ruim = erradas.length > 0 || abre !== fecha || colchete;
    add(
      "variaveis",
      !ruim,
      "erro",
      erradas.length ? `Variável que não existe aqui: ${erradas.map((e) => `{${e}}`).join(", ")}` : abre !== fecha ? "Chave sem par" : colchete ? "Sobrou campo entre colchetes" : "Variáveis certas"
    );
  }

  if (op.original !== undefined) {
    const antes = new Set(numerosDoTexto(op.original));
    const novos = [...new Set(numerosDoTexto(t).filter((n) => !antes.has(n)))];
    add("fatos", novos.length === 0, "erro", novos.length ? `Número que não estava no seu texto: ${novos.join(", ")}` : "Nenhum número novo");
  }

  // Fechamento: uma pergunta, no fim.
  const perguntas = (t.match(/\?/g) ?? []).length;
  const fimEmPergunta = /\?\s*(?:\p{Extended_Pictographic}\s*)*$/u.test(t);
  add(
    "pergunta",
    perguntas >= 1 && perguntas <= 2 && fimEmPergunta,
    "aviso",
    perguntas === 0 ? "Sem pergunta no fim" : !fimEmPergunta ? "A pergunta não está no fim" : perguntas > 2 ? `${perguntas} perguntas (prefira uma)` : "Fecha com uma pergunta"
  );

  const gritos = (t.replace(/\{[a-z_]+\}/g, "").match(/(?<![\p{L}])\p{Lu}{4,}(?![\p{L}])/gu) ?? []).filter((w) => !SIGLAS.has(w.toUpperCase()));
  add("maiusculas", gritos.length === 0, "aviso", gritos.length ? `Palavra em maiúsculas: ${gritos.slice(0, 3).join(", ")}` : "Sem maiúsculas gritando");

  const exclamacao = /!{2,}/.test(t) || (t.match(/!/g) ?? []).length > 2;
  add("exclamacao", !exclamacao, "aviso", exclamacao ? "Exclamação demais" : "Exclamação na medida");

  if (/exclusiv[oa]s?/iu.test(t)) add("exclusivo", false, "aviso", "Diz exclusivo: só se for verdade");

  return out;
}

export function problemasGraves(checagem: Checagem[]): Checagem[] {
  return checagem.filter((c) => !c.ok && c.nivel === "erro");
}

export function avisos(checagem: Checagem[]): Checagem[] {
  return checagem.filter((c) => !c.ok && c.nivel === "aviso");
}

/** Lista curta para devolver à IA pedindo a correção. */
export function textoDosProblemas(checagem: Checagem[]): string {
  return checagem
    .filter((c) => !c.ok)
    .map((c) => `- ${c.texto}`)
    .join("\n");
}

/** Separa "ABORDAGEM: ..." da mensagem (formato pedido no modo reescrever). */
export function separarAbordagem(saida: string): { abordagem: string | null; mensagem: string } {
  const s = saida.trim();
  const m = s.match(/^ABORDAGEM:\s*(.+?)\s*(?:\r?\n)+([\s\S]*)$/i);
  if (!m) return { abordagem: null, mensagem: s };
  return { abordagem: m[1].trim().slice(0, 200), mensagem: m[2].trim() };
}
