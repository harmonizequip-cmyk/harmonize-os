// Conta em aberto da cliente (pedido do dono, 28/11/2026): várias locações já
// salvas e ainda não pagas numa imagem só, com a conta de cada uma (disparos,
// faixa, deslocamento, o que já foi pago, o que falta) e a soma no topo. Usa o
// mesmo desenho da imagem do cálculo (lib/calculo-image.ts, modo "extrato").
//
// A locação salva não guarda desconto nem itens da calculadora. A conta sai
// pela tabela (ou pelo custo negociado, ou pelo pacote de horas lido das
// observações) e, quando o valor gravado fica abaixo, a diferença aparece como
// desconto (acima, como acréscimo), para a cliente ver o cálculo completo
// (pedido do dono, 06/12/2026). Sem disparos ou sem tabela, "Valor combinado".

import { descreverFaixa, reais, separarLinhaFaixa, tabelaNormal, type DadosImagemCalculo, type LinhaRecibo } from "./calculo-image";
import { aluguelCombinado, type FormaCobranca } from "./forma-cobranca";
import { calcularLocacao, calcularPorHora, pacoteHora, type PricingConfig, type RentalPricingBreakdown } from "./rental-pricing";

export interface LocacaoExtrato {
  id: string;
  data: string;
  dataFim?: string | null;
  equipamento?: string | null;
  disparos: number;
  /** rentals.calculated_value */
  valor: number;
  /** Deslocamento gravado na locação. */
  valorDeslocamento?: number | null;
  kmIda?: number | null;
  /** true: o deslocamento já está dentro do valor (feito na calculadora). */
  deslocamentoIncluso?: boolean | null;
  custoManual?: number | null;
  /** rentals.notes: de lá sai o pacote do disparo livre por hora. */
  notas?: string | null;
  /** Taxa de reserva paga (rentals_situacao_pagamento.credito_taxa). */
  creditoTaxa?: number;
  totalPago?: number;
  /** rentals_situacao_pagamento.saldo */
  saldo: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const inteiro = (n: number) => n.toLocaleString("pt-BR");

function dataBr(iso: string): string {
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
}

export function periodoExtrato(l: Pick<LocacaoExtrato, "data" | "dataFim">): string {
  if (l.dataFim && l.dataFim !== l.data) return `${dataBr(l.data).slice(0, 5)} a ${dataBr(l.dataFim)}`;
  return dataBr(l.data);
}

/** Lê das observações o "Disparo livre por hora: pacote de 10 h, das 08:30 às 00:58, 6,5 h excedente(s), 2 membrana(s) furada(s)". */
export function lerNotaPorHora(notas: string | null | undefined): { pacoteHoras: number; horasExcedentes: number; membranas: number; inicio?: string; fim?: string } | null {
  const linha = (notas ?? "").split("\n").find((l) => l.includes("Disparo livre por hora"));
  if (!linha) return null;
  const num = (t: string) => Number(t.replace(",", "."));
  const pac = /pacote de ([\d,.]+) h/.exec(linha);
  if (!pac || !pacoteHora(num(pac[1]))) return null;
  const exc = /([\d,.]+) h excedente/.exec(linha);
  const mem = /(\d+) membrana/.exec(linha);
  const hor = /das (\d{2}:\d{2}) às (\d{2}:\d{2})/.exec(linha);
  return {
    pacoteHoras: num(pac[1]),
    horasExcedentes: exc ? num(exc[1]) : 0,
    membranas: mem ? Number(mem[1]) : 0,
    ...(hor ? { inicio: hor[1], fim: hor[2] } : {}),
  };
}

/**
 * Conta que explica o valor gravado. Se o valor gravado ficou abaixo da conta,
 * a última linha é o desconto ("Desconto (7%): R$ 6.125,00 - R$ 5.700,00 = R$ 425,00");
 * acima, um acréscimo. Null quando não dá para montar a conta.
 */
export function contaDaFaixa(l: LocacaoExtrato, cfg: PricingConfig, tabelaAntiga: boolean, forma: FormaCobranca | null = null): string[] | null {
  if (!(l.disparos > 0)) return null;
  const base = r2(l.valor - (l.deslocamentoIncluso ? Number(l.valorDeslocamento ?? 0) : 0));
  const hora = lerNotaPorHora(l.notas);
  let pricing: RentalPricingBreakdown;
  try {
    pricing = hora ? calcularPorHora(l.disparos, hora, cfg) : calcularLocacao(l.disparos, cfg, tabelaAntiga && l.custoManual == null);
  } catch {
    return null;
  }
  const faixa = descreverFaixa(pricing, hora ? null : l.custoManual ?? null, l.disparos);
  const aluguel = !hora && l.custoManual == null && pricing.antiga ? aluguelCombinado(pricing.antiga.aluguel, forma?.aluguel) : 0;
  // No disparo livre, a comparação com a tabela normal sai à parte (linhasDaLocacao).
  const linhas = hora ? faixa.faixaLinhas.filter((t) => !t.startsWith("Desconto (")) : [...faixa.faixaLinhas];
  // Desconto combinado no cadastro (só nos disparos), quando a conta com ele bate.
  let combinado = 0;
  if (!hora && forma?.descontoPct) {
    const d = r2(faixa.valorDisparos * (forma.descontoPct / 100));
    const adic = r2((forma.adicionais ?? []).reduce((s, a) => s + a.valor, 0));
    if (Math.abs(r2(faixa.valorDisparos - d + aluguel + adic) - base) <= 0.01) {
      combinado = d;
      linhas.push(`Desconto (${String(forma.descontoPct).replace(".", ",")}%): sobre ${reais(faixa.valorDisparos)} = -${reais(d)}`);
    }
  }
  if (aluguel > 0) linhas.push(`Aluguel do equipamento: ${reais(aluguel)}`);
  let adicionais = 0;
  if (!hora) {
    for (const a of forma?.adicionais ?? []) {
      linhas.push(`${a.nome}: ${reais(a.valor)}`);
      adicionais = r2(adicionais + a.valor);
    }
  }
  const conta = r2(faixa.valorDisparos - combinado + aluguel + adicionais);
  if (!(conta > 0)) return null;
  const dif = r2(conta - base);
  if (dif > 0.01) {
    const pct = Math.round((dif / conta) * 100);
    linhas.push(`Desconto${pct > 0 ? ` (${pct}%)` : ""}: ${reais(conta)} - ${reais(base)} = -${reais(dif)}`);
  } else if (dif < -0.01) {
    linhas.push(`Acréscimo combinado: ${reais(-dif)}`);
  }
  return linhas;
}

/** Linhas do recibo de uma locação, na ordem da imagem. */
export function linhasDaLocacao(l: LocacaoExtrato, cfg: PricingConfig, tabelaAntiga: boolean, forma: FormaCobranca | null = null): LinhaRecibo[] {
  const out: LinhaRecibo[] = [];
  out.push({ tipo: "secao", rotulo: `Locação de ${periodoExtrato(l)}${l.equipamento ? ` · ${l.equipamento}` : ""}` });
  out.push({ tipo: "linha", rotulo: "Disparos realizados", valor: inteiro(l.disparos) });
  const conta = contaDaFaixa(l, cfg, tabelaAntiga, forma);
  // Disparo livre por hora: primeiro quanto sairia pela tabela normal.
  const normal = lerNotaPorHora(l.notas) && conta ? tabelaNormal(l.disparos, calcularLocacao(l.disparos, cfg)) : null;
  const base = r2(l.valor - (l.deslocamentoIncluso ? Number(l.valorDeslocamento ?? 0) : 0));
  const mostrarNormal = normal != null && normal.valorDisparos > base + 0.01;
  if (normal && mostrarNormal) {
    out.push({ tipo: "secao", rotulo: `Pela tabela normal · ${normal.faixaChip}` });
    for (const t of normal.faixaLinhas) {
      const { rotulo, valor } = separarLinhaFaixa(t);
      out.push({ tipo: "linha", rotulo, valor });
    }
    out.push({ tipo: "subtotal", rotulo: "Valor pela tabela normal", valor: reais(normal.valorDisparos) });
    out.push({ tipo: "secao", rotulo: "Disparo livre por hora (o que ela paga)" });
  }
  if (conta) {
    for (const t of conta) {
      const { rotulo, valor } = separarLinhaFaixa(t);
      const desconto = /^(Desconto(?: \(\d+%\))?): (.+)$/.exec(rotulo);
      if (desconto) out.push({ tipo: "linha", rotulo: desconto[1], detalhe: desconto[2], valor, tom: valor?.startsWith("-") ? "menos" : undefined });
      else out.push({ tipo: "linha", rotulo, valor });
    }
  }
  out.push({ tipo: "subtotal", rotulo: conta ? "Valor da locação" : "Valor combinado da locação", valor: reais(l.valor) });
  if (normal && mostrarNormal) {
    const desc = r2(normal.valorDisparos - base);
    out.push({
      tipo: "linha",
      rotulo: `Desconto real sobre a tabela (${Math.round((desc / normal.valorDisparos) * 100)}%)`,
      detalhe: `${reais(normal.valorDisparos)} - ${reais(base)}`,
      valor: `-${reais(desc)}`,
      tom: "credito",
    });
  }
  const desloc = Number(l.valorDeslocamento ?? 0);
  if (desloc > 0 && !l.deslocamentoIncluso) {
    out.push({
      tipo: "linha",
      rotulo: l.kmIda ? `Deslocamento (${inteiro(Number(l.kmIda))} km de ida)` : "Deslocamento",
      valor: reais(desloc),
      tom: "mais",
    });
  }
  if ((l.creditoTaxa ?? 0) > 0) out.push({ tipo: "linha", rotulo: "Taxa de reserva já paga", valor: `-${reais(l.creditoTaxa ?? 0)}`, tom: "menos" });
  if ((l.totalPago ?? 0) > 0) out.push({ tipo: "linha", rotulo: "Já pago", valor: `-${reais(l.totalPago ?? 0)}`, tom: "menos" });
  out.push({ tipo: "subtotal", rotulo: "Falta desta locação", valor: reais(l.saldo) });
  return out;
}

/** Dados da imagem "Conta em aberto": as locações da mais antiga para a mais nova e a soma do que falta. */
export function montarDadosExtrato(params: {
  cliente: string | null;
  locacoes: LocacaoExtrato[];
  pricing: PricingConfig;
  tabelaAntiga?: boolean;
  /** Forma de cobrança combinada da cliente (clients.cobranca). */
  forma?: FormaCobranca | null;
  hoje: string;
}): DadosImagemCalculo {
  const lista = [...params.locacoes].filter((l) => l.saldo > 0.009).sort((a, b) => a.data.localeCompare(b.data));
  const total = r2(lista.reduce((s, l) => s + l.saldo, 0));
  const disparos = lista.reduce((s, l) => s + (l.disparos || 0), 0);
  return {
    modo: "extrato",
    cliente: params.cliente,
    dataEvento: params.hoje,
    contagemInicial: 0,
    contagemFinal: 0,
    disparos,
    faixaTitulo: lista.length === 1 ? "1 LOCAÇÃO" : `${lista.length} LOCAÇÕES`,
    faixaSubtitulo: "",
    faixaChip: "",
    faixaLinhas: [],
    valorDisparos: total,
    ajustes: [],
    total,
    observacaoTotal: lista.length > 1 ? "Soma do que falta pagar de cada locação" : null,
    extrato: lista.map((l) => linhasDaLocacao(l, params.pricing, !!params.tabelaAntiga, params.forma ?? null)),
  };
}
