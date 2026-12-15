// De onde vêm os clientes (pedido do dono, 15/12/2026): por origem do cadastro
// (clients.origem), quantos contatos chegaram, quantos alugaram, a conversão,
// quantas locações e quanto faturaram. Serve para saber qual canal dá mais
// retorno e decidir onde investir. Regra pura, testada em origens-clientes.test.ts.

export type JanelaOrigem = "tudo" | "12m" | "90d" | "ano";

export const JANELAS: { id: JanelaOrigem; rotulo: string }[] = [
  { id: "tudo", rotulo: "Desde sempre" },
  { id: "ano", rotulo: "Este ano" },
  { id: "12m", rotulo: "Últimos 12 meses" },
  { id: "90d", rotulo: "Últimos 90 dias" },
];

export function lerJanela(v: string | undefined): JanelaOrigem {
  return JANELAS.some((j) => j.id === v) ? (v as JanelaOrigem) : "tudo";
}

/** Primeiro dia (AAAA-MM-DD) da janela, contada a partir de hoje; nulo = desde sempre. */
export function inicioDaJanela(janela: JanelaOrigem, hoje: string): string | null {
  if (janela === "tudo") return null;
  if (janela === "ano") return `${hoje.slice(0, 4)}-01-01`;
  const d = new Date(`${hoje}T12:00:00Z`);
  if (janela === "12m") d.setUTCFullYear(d.getUTCFullYear() - 1);
  else d.setUTCDate(d.getUTCDate() - 90);
  return d.toISOString().slice(0, 10);
}

export type ClienteOrigem = { id: string; origem: string | null; criadoEm: string | null };
export type LocacaoOrigem = { clientId: string | null; valor: number };

export type LinhaOrigem = {
  origem: string; // código; "" = sem origem
  contatos: number;
  alugaram: number;
  conversao: number; // 0 a 1
  locacoes: number;
  faturado: number;
  ticket: number; // faturado / alugaram
  fatia: number; // parte do faturamento total, 0 a 1
};

export type ResumoOrigens = {
  linhas: LinhaOrigem[];
  totalContatos: number;
  totalAlugaram: number;
  totalFaturado: number;
  /** Origem que mais faturou (sem contar "sem origem"). */
  maisFatura: LinhaOrigem | null;
  /** Melhor conversão entre as origens com pelo menos 3 contatos (sem contar "sem origem"). */
  melhorConversao: LinhaOrigem | null;
};

/**
 * Junta clientes e locações por origem. Quem entra é decidido pela data de
 * cadastro (criadoEm a partir de `desde`); as locações contam todas as daquela
 * pessoa, de qualquer data, porque o retorno do canal é tudo o que ela trouxe.
 */
export function resumirOrigens(clientes: ClienteOrigem[], locacoes: LocacaoOrigem[], desde: string | null = null): ResumoOrigens {
  const porCliente = new Map<string, { n: number; valor: number }>();
  for (const l of locacoes) {
    if (!l.clientId) continue;
    const a = porCliente.get(l.clientId) ?? { n: 0, valor: 0 };
    a.n += 1;
    a.valor += Number(l.valor) || 0;
    porCliente.set(l.clientId, a);
  }
  const mapa = new Map<string, LinhaOrigem>();
  for (const c of clientes) {
    if (desde && (!c.criadoEm || c.criadoEm.slice(0, 10) < desde)) continue;
    const origem = (c.origem ?? "").trim();
    const linha =
      mapa.get(origem) ?? { origem, contatos: 0, alugaram: 0, conversao: 0, locacoes: 0, faturado: 0, ticket: 0, fatia: 0 };
    linha.contatos += 1;
    const loc = porCliente.get(c.id);
    if (loc && loc.n > 0) {
      linha.alugaram += 1;
      linha.locacoes += loc.n;
      linha.faturado += loc.valor;
    }
    mapa.set(origem, linha);
  }
  const linhas = [...mapa.values()];
  const totalFaturado = linhas.reduce((s, l) => s + l.faturado, 0);
  for (const l of linhas) {
    l.conversao = l.contatos ? l.alugaram / l.contatos : 0;
    l.ticket = l.alugaram ? l.faturado / l.alugaram : 0;
    l.fatia = totalFaturado ? l.faturado / totalFaturado : 0;
  }
  // Sem origem sempre no fim; o resto pelo faturamento, depois por quem alugou.
  linhas.sort(
    (a, b) =>
      Number(a.origem === "") - Number(b.origem === "") ||
      b.faturado - a.faturado ||
      b.alugaram - a.alugaram ||
      b.contatos - a.contatos
  );
  const comOrigem = linhas.filter((l) => l.origem !== "");
  const maisFatura = comOrigem.find((l) => l.faturado > 0) ?? null;
  const melhorConversao =
    [...comOrigem].filter((l) => l.contatos >= 3 && l.alugaram > 0).sort((a, b) => b.conversao - a.conversao || b.contatos - a.contatos)[0] ??
    null;
  return {
    linhas,
    totalContatos: linhas.reduce((s, l) => s + l.contatos, 0),
    totalAlugaram: linhas.reduce((s, l) => s + l.alugaram, 0),
    totalFaturado,
    maisFatura,
    melhorConversao,
  };
}
