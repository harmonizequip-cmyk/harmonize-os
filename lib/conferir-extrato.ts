// Conferir extrato da conta (04/12/2026, pedido do dono). Funções puras e testadas.
//
// O dono importa o extrato da conta do Nubank (OFX, PJ ou PF) e a tela compara
// cada movimento do banco com os lançamentos do app:
//   - "bate": mesmo valor (centavo a centavo), mesmo sentido, até 3 dias de diferença;
//   - "parecido": valor quase igual (até R$ 1 ou 1%) ou dois lançamentos que somam
//     o movimento; o dono confirma se é o mesmo;
//   - "falta": não achou nada; o dono lança, marca como retirada, caixinha,
//     pagamento de fatura ou ignora;
//   - "conferido": já decidido antes (tabela extrato_conferencias, pelo FITID).
// E a lista do que está no app no período e não apareceu no banco.
//
// Extrato do Nubank (conta): cada <STMTTRN> tem DTPOSTED, TRNAMT (saída negativa),
// FITID (um código único por movimento) e MEMO ("Transferência recebida pelo Pix -
// NOME - CPF - BANCO...", "Compra no débito - LOJA", "Aplicação RDB", "Resgate RDB",
// "Pagamento de fatura").

import { decodificarArquivo, sugerirCategoria } from "./importar-fatura";

export { decodificarArquivo };

export interface MovExtrato {
  fitid: string;
  data: string; // AAAA-MM-DD
  /** Com sinal: entrada positiva, saída negativa. */
  valor: number;
  memo: string;
}

export interface ExtratoLido {
  conta: string | null;
  inicio: string | null;
  fim: string | null;
  saldo: number | null;
  movs: MovExtrato[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const semAcento = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const entidades = (t: string) =>
  t.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

function etiqueta(bloco: string, nome: string): string | null {
  const m = new RegExp(`<${nome}>([^<\\r\\n]*)`, "i").exec(bloco);
  return m ? entidades(m[1].trim()) : null;
}

function dataOfx(valor: string | null): string | null {
  const m = valor ? /^(\d{4})(\d{2})(\d{2})/.exec(valor) : null;
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** Lê o OFX do extrato da conta (não da fatura do cartão). */
export function lerExtratoOfx(texto: string): ExtratoLido {
  if (!/<OFX>/i.test(texto)) throw new Error("Não parece um arquivo OFX. No app do Nubank: Conta > Extrato > exportar em OFX.");
  if (/<CCSTMTRS>/i.test(texto) && !/<STMTRS>/i.test(texto))
    throw new Error("Este arquivo é a fatura do cartão. Para o cartão, use Cartões > Importar fatura. Aqui vai o extrato da conta.");
  const movs: MovExtrato[] = [];
  const vistos = new Map<string, number>();
  for (const m of texto.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|<\/BANKTRANLIST>)/gi)) {
    const bloco = m[1];
    const data = dataOfx(etiqueta(bloco, "DTPOSTED"));
    const valor = Number((etiqueta(bloco, "TRNAMT") ?? "").replace(",", "."));
    if (!data || !Number.isFinite(valor) || valor === 0) continue;
    const memo = etiqueta(bloco, "MEMO") ?? "Sem descrição";
    let fitid = etiqueta(bloco, "FITID") ?? `${data}|${valor}|${memo}`;
    // Código repetido no mesmo arquivo (banco que não manda código único): numera.
    const n = vistos.get(fitid) ?? 0;
    vistos.set(fitid, n + 1);
    if (n > 0) fitid = `${fitid}#${n + 1}`;
    movs.push({ fitid: fitid.slice(0, 200), data, valor: r2(valor), memo: memo.slice(0, 300) });
  }
  if (movs.length === 0) throw new Error("Nenhum movimento encontrado no arquivo.");
  const saldo = Number((etiqueta(texto, "BALAMT") ?? "").replace(",", "."));
  return {
    conta: etiqueta(texto, "ACCTID"),
    inicio: dataOfx(etiqueta(texto, "DTSTART")),
    fim: dataOfx(etiqueta(texto, "DTEND")),
    saldo: Number.isFinite(saldo) ? r2(saldo) : null,
    movs: movs.sort((a, b) => a.data.localeCompare(b.data)),
  };
}

/** Quem pagou ou recebeu, tirado do MEMO ("Transferência recebida pelo Pix - NOME - CPF..." vira "NOME"). */
export function contraparte(memo: string): string {
  const partes = memo.split(" - ").map((p) => p.trim());
  if (partes.length >= 2 && /^(transfer[eê]ncia|compra|pagamento|pix|ted|doc|boleto|d[eé]bito|dep[oó]sito)/i.test(partes[0]))
    return partes[1];
  return memo.trim();
}

/** Descrição curta para o lançamento ("Pix de NOME", "Compra no débito: LOJA"). */
export function descricaoSugerida(m: MovExtrato): string {
  const memo = m.memo.trim();
  const quem = contraparte(memo);
  if (quem === memo) return memo.slice(0, 120);
  if (/^compra no d[eé]bito/i.test(memo)) return `Débito: ${quem}`.slice(0, 120);
  if (/recebid/i.test(memo)) return `Pix de ${quem}`.slice(0, 120);
  if (/enviad/i.test(memo)) return `Pix para ${quem}`.slice(0, 120);
  return quem.slice(0, 120);
}

export type Sugestao = "caixinha" | "fatura" | "retirada" | "laminas" | "lancar";

export const ROTULO_SUGESTAO: Record<Sugestao, string> = {
  caixinha: "Caixinha",
  fatura: "Pagamento de fatura",
  retirada: "Retirada",
  laminas: "Lâminas (Laser Dream)",
  lancar: "Lançar",
};

export const CATEGORIA_CAIXINHA = "Caixinha";
export const CATEGORIA_LAMINAS = "Lâminas (Laser Dream)";

/** Aplicação ou resgate da caixinha do Nubank (RDB). */
export function ehCaixinha(memo: string): boolean {
  return /^(aplica[cç][aã]o|resgate)\s+rdb\b/i.test(memo.trim()) || /caixinha/i.test(memo);
}

export function ehPagamentoFatura(memo: string): boolean {
  return /^pagamento de fatura/i.test(memo.trim());
}

/**
 * Pix para o próprio dono (todas as palavras do nome dele aparecem em quem recebeu)
 * ou para a Nu Pagamentos (paga o cartão pessoal dele). Só na Harmonize.
 */
export function ehRetirada(m: MovExtrato, nomeDono?: string | null): boolean {
  if (m.valor >= 0) return false;
  const quem = semAcento(contraparte(m.memo));
  if (/^nu pagamentos/.test(quem)) return true;
  const palavras = semAcento(nomeDono ?? "")
    .split(/\s+/)
    .filter((p) => p.length >= 3 && !/^(dr|dra|de|da|do|dos|das)$/.test(p));
  return palavras.length > 0 && palavras.every((p) => new RegExp(`(^|\\s)${p}(\\s|$)`).test(quem));
}

/** Pix pequeno que entra na Harmonize: lâmina vendida às clientes da Laser Dream. */
export const LIMITE_LAMINA = 10;

export function sugestaoDe(m: MovExtrato, escopo: "harmonize" | "pessoal", nomeDono?: string | null): Sugestao {
  if (ehCaixinha(m.memo)) return "caixinha";
  if (ehPagamentoFatura(m.memo)) return "fatura";
  if (escopo === "harmonize" && ehRetirada(m, nomeDono)) return "retirada";
  if (escopo === "harmonize" && m.valor > 0 && m.valor <= LIMITE_LAMINA && /recebid/i.test(m.memo)) return "laminas";
  return "lancar";
}

/** Categoria (id) sugerida para lançar; vazio quando não há palpite. */
export function categoriaSugerida(
  m: MovExtrato,
  sug: Sugestao,
  categorias: { id: string; name: string; type: string }[],
): string {
  const tipo = m.valor > 0 ? "entrada" : "saida";
  const doTipo = categorias.filter((c) => c.type === tipo);
  const porNome = (n: string) => doTipo.find((c) => semAcento(c.name).trim() === semAcento(n))?.id ?? "";
  if (sug === "caixinha") return porNome(CATEGORIA_CAIXINHA);
  if (sug === "retirada") return porNome("Retiradas");
  if (sug === "laminas") return porNome(CATEGORIA_LAMINAS);
  const quem = semAcento(contraparte(m.memo));
  if (/energisa|neoenergia|cosern|celpe|coelba|enel\b/.test(quem)) {
    const c = doTipo.find((x) => /energia|luz/.test(semAcento(x.name)));
    if (c) return c.id;
  }
  if (/raizen|shell box/.test(quem)) {
    const c = doTipo.find((x) => /combust/.test(semAcento(x.name)));
    if (c) return c.id;
  }
  return sugerirCategoria(contraparte(m.memo), doTipo);
}

// ---------- Comparação com os lançamentos do app ----------

export interface LancApp {
  id: string;
  data: string;
  /** Com sinal: entrada positiva, saída negativa. */
  valor: number;
  descricao: string;
  categoria: string | null;
}

export interface Conferido {
  fitid: string;
  decisao: "lancado" | "ja_estava" | "ignorado";
  transaction_id: string | null;
}

export type Situacao = "bate" | "parecido" | "falta" | "conferido";

export interface LinhaConferencia {
  mov: MovExtrato;
  situacao: Situacao;
  /** Lançamento(s) do app ligados ("parecido" pode ser a soma de dois). */
  lancs: LancApp[];
  decisao?: Conferido["decisao"];
  sugestao: Sugestao;
}

export interface ResultadoConferencia {
  linhas: LinhaConferencia[];
  /** Lançamentos do período que não apareceram no banco. */
  soNoApp: LancApp[];
  contagem: Record<Situacao, number>;
}

export const DIAS_TOLERANCIA = 3;

function diasEntre(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000;
}

/** Valor quase igual: até R$ 1 ou 1% de diferença (centavos de taxa, arredondamento). */
export function quaseIgual(a: number, b: number): boolean {
  if (Math.sign(a) !== Math.sign(b)) return false;
  const d = Math.abs(Math.abs(a) - Math.abs(b));
  return d > 0.005 && d <= Math.max(1, Math.abs(a) * 0.01) + 0.005;
}

export function compararExtrato(
  extrato: ExtratoLido,
  lancs: LancApp[],
  conferidos: Conferido[],
  opcoes: {
    escopo: "harmonize" | "pessoal";
    nomeDono?: string | null;
    /** Movimentos que o dono disse que não são o lançamento parecido: ficam como "falta". */
    separados?: Set<string>;
  },
): ResultadoConferencia {
  const porFitid = new Map(conferidos.map((c) => [c.fitid, c]));
  const usados = new Set<string>(conferidos.map((c) => c.transaction_id).filter((x): x is string => !!x));
  const linhas: LinhaConferencia[] = extrato.movs.map((mov) => {
    const c = porFitid.get(mov.fitid);
    const sugestao = sugestaoDe(mov, opcoes.escopo, opcoes.nomeDono);
    if (c) {
      const l = c.transaction_id ? lancs.filter((x) => x.id === c.transaction_id) : [];
      return { mov, situacao: "conferido", lancs: l, decisao: c.decisao, sugestao };
    }
    return { mov, situacao: "falta", lancs: [], sugestao };
  });

  const livres = () => lancs.filter((l) => !usados.has(l.id));
  const maisPerto = (mov: MovExtrato, cands: LancApp[]) =>
    cands
      .filter((l) => diasEntre(l.data, mov.data) <= DIAS_TOLERANCIA)
      .sort((a, b) => diasEntre(a.data, mov.data) - diasEntre(b.data, mov.data))[0];

  const procurar = (ln: LinhaConferencia) => ln.situacao === "falta" && !opcoes.separados?.has(ln.mov.fitid);
  // 1. Valor exato.
  for (const ln of linhas) {
    if (!procurar(ln)) continue;
    const l = maisPerto(ln.mov, livres().filter((x) => Math.round(x.valor * 100) === Math.round(ln.mov.valor * 100)));
    if (l) {
      usados.add(l.id);
      ln.situacao = "bate";
      ln.lancs = [l];
    }
  }
  // 2. Valor quase igual.
  for (const ln of linhas) {
    if (!procurar(ln)) continue;
    const l = maisPerto(ln.mov, livres().filter((x) => quaseIgual(ln.mov.valor, x.valor)));
    if (l) {
      usados.add(l.id);
      ln.situacao = "parecido";
      ln.lancs = [l];
    }
  }
  // 3. Dois lançamentos que somam o movimento (pagamento dividido em duas linhas no app).
  for (const ln of linhas) {
    if (!procurar(ln)) continue;
    const alvo = Math.round(ln.mov.valor * 100);
    const cands = livres().filter(
      (x) => Math.sign(x.valor) === Math.sign(ln.mov.valor) && Math.abs(x.valor) < Math.abs(ln.mov.valor) && diasEntre(x.data, ln.mov.data) <= DIAS_TOLERANCIA,
    );
    achou: for (let i = 0; i < cands.length; i++)
      for (let j = i + 1; j < cands.length; j++)
        if (Math.abs(Math.round(cands[i].valor * 100) + Math.round(cands[j].valor * 100) - alvo) <= 1) {
          usados.add(cands[i].id);
          usados.add(cands[j].id);
          ln.situacao = "parecido";
          ln.lancs = [cands[i], cands[j]];
          break achou;
        }
  }

  const ini = extrato.inicio ?? extrato.movs[0]?.data ?? "";
  const fim = extrato.fim ?? extrato.movs[extrato.movs.length - 1]?.data ?? "";
  const soNoApp = lancs
    .filter((l) => !usados.has(l.id) && l.data >= ini && l.data <= fim)
    .sort((a, b) => a.data.localeCompare(b.data));
  const contagem: Record<Situacao, number> = { bate: 0, parecido: 0, falta: 0, conferido: 0 };
  for (const ln of linhas) contagem[ln.situacao]++;
  return { linhas, soNoApp, contagem };
}

// ---------- Grupos para lançar de uma vez ----------

export interface GrupoFalta {
  chave: string;
  titulo: string;
  sugestao: Sugestao;
  linhas: LinhaConferencia[];
  total: number;
}

/**
 * Junta o que falta para decidir de uma vez: as lâminas num grupo só, e movimentos
 * do mesmo sentido para a mesma pessoa ou loja (ex.: 7 Pix para a Raízen).
 * Grupo de um movimento só fica sozinho.
 */
export function agruparFaltas(linhas: LinhaConferencia[]): GrupoFalta[] {
  const grupos = new Map<string, GrupoFalta>();
  for (const ln of linhas) {
    if (ln.situacao !== "falta") continue;
    const sentido = ln.mov.valor > 0 ? "e" : "s";
    const quem = contraparte(ln.mov.memo);
    const chave = ln.sugestao === "laminas" ? "laminas" : `${sentido}|${ln.sugestao}|${semAcento(quem)}`;
    const titulo = ln.sugestao === "laminas" ? "Lâminas (Pix pequenos)" : quem;
    const g = grupos.get(chave) ?? { chave, titulo, sugestao: ln.sugestao, linhas: [], total: 0 };
    g.linhas.push(ln);
    g.total = r2(g.total + ln.mov.valor);
    grupos.set(chave, g);
  }
  return [...grupos.values()].sort((a, b) => a.linhas[0].mov.data.localeCompare(b.linhas[0].mov.data));
}

/** Itens no formato das funções do banco (lancar_do_extrato, conferir_extrato). */
export function itensParaBanco(linhas: { mov: MovExtrato }[]): { fitid: string; data: string; valor: number; memo: string }[] {
  return linhas.map(({ mov }) => ({ fitid: mov.fitid, data: mov.data, valor: mov.valor, memo: mov.memo }));
}

/** Saldo das caixinhas pelo que foi lançado: guardou (saída) menos tirou (entrada), mais a base informada. */
export function saldoCaixinha(
  lancamentos: { type: string; amount: number | string; categoria: string | null }[],
  base = 0,
): number {
  return r2(
    lancamentos
      .filter((t) => semAcento(t.categoria ?? "").trim() === "caixinha")
      .reduce((s, t) => s + (t.type === "saida" ? 1 : -1) * Number(t.amount), base),
  );
}

export function ehCategoriaCaixinha(nome: string | null | undefined): boolean {
  return !!nome && semAcento(nome).trim() === "caixinha";
}

/**
 * Fatura que um pagamento do extrato paga: até o dia do vencimento, a do próprio mês;
 * depois dele, é adiantamento da fatura do mês seguinte. O dono pode trocar na tela.
 */
export function refDoPagamento(data: string, diaVencimento: number): string {
  const [a, m, d] = data.split("-").map(Number);
  if (d <= diaVencimento) return `${a}-${String(m).padStart(2, "0")}`;
  return m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, "0")}`;
}
