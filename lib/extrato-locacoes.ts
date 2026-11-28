// Conta em aberto da cliente (pedido do dono, 28/11/2026): várias locações já
// salvas e ainda não pagas numa imagem só, com a conta de cada uma (disparos,
// faixa, deslocamento, o que já foi pago, o que falta) e a soma no topo. Usa o
// mesmo desenho da imagem do cálculo (lib/calculo-image.ts, modo "extrato").
//
// A locação salva não guarda desconto nem itens da calculadora: a conta da
// faixa só aparece quando o valor pela tabela (ou pelo custo negociado) bate
// com o valor gravado; senão sai "Valor combinado", sem inventar a conta.

import { descreverFaixa, reais, separarLinhaFaixa, type DadosImagemCalculo, type LinhaRecibo } from "./calculo-image";
import { calcularLocacao, type PricingConfig } from "./rental-pricing";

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

/** Conta da faixa que explica o valor gravado, ou null quando não bate (desconto, itens, valor digitado). */
export function contaDaFaixa(l: LocacaoExtrato, cfg: PricingConfig, tabelaAntiga: boolean): string[] | null {
  if (!(l.disparos > 0)) return null;
  const base = r2(l.valor - (l.deslocamentoIncluso ? Number(l.valorDeslocamento ?? 0) : 0));
  let pricing;
  try {
    pricing = calcularLocacao(l.disparos, cfg, tabelaAntiga && l.custoManual == null);
  } catch {
    return null;
  }
  const faixa = descreverFaixa(pricing, l.custoManual ?? null, l.disparos);
  const aluguel = l.custoManual == null ? pricing.antiga?.aluguel ?? 0 : 0;
  if (Math.abs(r2(faixa.valorDisparos + aluguel) - base) > 0.01) return null;
  const linhas = [...faixa.faixaLinhas];
  if (aluguel > 0) linhas.push(`Aluguel do equipamento: ${reais(aluguel)}`);
  return linhas;
}

/** Linhas do recibo de uma locação, na ordem da imagem. */
export function linhasDaLocacao(l: LocacaoExtrato, cfg: PricingConfig, tabelaAntiga: boolean): LinhaRecibo[] {
  const out: LinhaRecibo[] = [];
  out.push({ tipo: "secao", rotulo: `Locação de ${periodoExtrato(l)}${l.equipamento ? ` · ${l.equipamento}` : ""}` });
  out.push({ tipo: "linha", rotulo: "Disparos realizados", valor: inteiro(l.disparos) });
  const conta = contaDaFaixa(l, cfg, tabelaAntiga);
  if (conta) {
    for (const t of conta) {
      const { rotulo, valor } = separarLinhaFaixa(t);
      const desconto = /^(Desconto \(\d+%\)): (.+)$/.exec(rotulo);
      if (desconto) out.push({ tipo: "linha", rotulo: desconto[1], detalhe: desconto[2], valor });
      else out.push({ tipo: "linha", rotulo, valor });
    }
  }
  out.push({ tipo: "subtotal", rotulo: conta ? "Valor da locação" : "Valor combinado da locação", valor: reais(l.valor) });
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
    extrato: lista.map((l) => linhasDaLocacao(l, params.pricing, !!params.tabelaAntiga)),
  };
}
