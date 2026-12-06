// ============================================================
// HARMONIZE OS — Calculadora unificada de locação (leva 2)
// ============================================================
// Suporte de cálculo para o CalculadoraLocacaoModal: junta a fórmula real
// de precificação (lib/rental-pricing.ts) com os recursos novos da leva O
// (pagamento múltiplo/parcial, deslocamento, custo por disparo negociado)
// e monta o texto de resumo para copiar/enviar no WhatsApp.
//
// Substitui lib/rental-summary.ts (usado só pelos dois modais antigos,
// removidos nesta leva) por uma versão que também sabe de itens
// personalizados (+ / -) e de mais de um pagamento por locação.
// ============================================================

import type {
  RentalPricingBreakdown,
  MentoriaPricingBreakdown,
} from "./rental-pricing";
import { RESERVATION_FEE, TABELA_ANTIGA, TABELA_HORA, calculateRentalValue, horasEntre, textoHoras } from "./rental-pricing";
import { DEFAULT_PREFERENCIAS, type Preferencias } from "./preferencias";
import { CONTAS_PIX_PADRAO, contaPorCodigo, type ContaPix } from "./contas-pix";

export const PAYMENT_METHODS = [
  { value: "pix", label: "PIX" },
  { value: "dinheiro", label: "Dinheiro" },
  { value: "debito", label: "Débito" },
  { value: "credito", label: "Crédito" },
  { value: "transferencia", label: "Transferência" },
  { value: "outros", label: "Outros" },
] as const;

// Permuta não entra em PAYMENT_METHODS (não é forma de despesa), mas aparece
// no resumo quando a cliente paga a locação com produto ou serviço.
export const PAYMENT_LABELS: Record<string, string> = {
  ...Object.fromEntries(PAYMENT_METHODS.map((p) => [p.value, p.label])),
  permuta: "Permuta",
};

// Contas PIX de sempre, no formato antigo (value/nome/chave). Desde 24/10/2026
// as contas vêm da tabela contas_pix (Configurações > Contas PIX; nas telas,
// useContasPix); esta lista é só a reserva quando a tabela não pode ser lida.
export const PIX_CONTAS = CONTAS_PIX_PADRAO.map((c) => ({ value: c.codigo, nome: c.titular, chave: c.chave }));

/** Código da conta (contas_pix.codigo, o mesmo de rental_payments.pix_conta). */
export type PixContaValue = string;

export type ReservationFeeStatus = "nao_aplica" | "ja_paga" | "cobrar_agora";

export interface ItemAjuste {
  id: string;
  desc: string;
  valor: number;
  tipo: "mais" | "menos";
}

export interface PagamentoLinha {
  id: string;
  forma: string;
  valor: number;
  // Espelho em texto puro do que a pessoa está digitando no campo de valor
  // (ex: "4189,8" no meio da digitação de "4189,80"). Existe só para o
  // <input> não perder a vírgula/centavos em andamento: se o input usasse
  // `valor` (number) diretamente, cada tecla reformataria o texto exibido
  // (ponto em vez de vírgula, sem casas decimais em progresso) e digitar
  // os centavos ficava impossível. `valor` continua sendo a fonte da
  // verdade pra cálculo/gravação; `valorTexto` é só de exibição.
  valorTexto: string;
  // Só relevante quando forma === "pix".
  pixConta: PixContaValue | "";
  // Data em que o pagamento entrou de fato (PIX caiu, cartão passou,
  // dinheiro foi recebido) — independente da data do HIPRO/evento
  // (rentals.event_date). Nasce com a data de hoje (mesma regra do
  // default do banco em registrar_pagamento_locacao), mas é editável:
  // um pagamento pode chegar dias antes ou depois do evento.
  data: string;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

// Deslocamento (leva O): R$ 50 a cada 50 km de ida e volta, arredondando
// pela regra dos 25 km (ex: 60 km de ida = 120 km ida+volta -> arredonda
// para 100 -> R$ 100; 70 km de ida = 140 km -> arredonda para 150 -> R$ 150).
// kmIda é só a distância de ida, digitada uma vez (a volta é assumida
// igual) — ver comentário de rentals.km_ida no schema.
// Valor e tamanho do bloco vêm de Configurações (padrão 50 e 50).
export function calcularValorDeslocamento(
  kmIda: number,
  cfg: Preferencias["deslocamento"] = DEFAULT_PREFERENCIAS.deslocamento
): number {
  if (!kmIda || kmIda <= 0) return 0;
  const idaEVolta = kmIda * 2;
  const blocos = Math.round(idaEVolta / cfg.kmPorBloco);
  return Math.round(blocos * cfg.valorPorBloco * 100) / 100;
}

export interface ResumoLocacaoInput {
  isMentoria: boolean;
  // Modo disparo:
  shots: number;
  pricing: RentalPricingBreakdown | null;
  // Override de leva O: preço por disparo negociado manualmente, em vez da
  // tabela em faixas. null = usa a tabela (pricing.totalValue).
  custoManualPorDisparo: number | null;
  // Modo mentoria:
  mentoriaPricing: MentoriaPricingBreakdown | null;

  kmIda: number;
  // Regra do deslocamento (Configurações). Ausente = padrão 50/50.
  deslocamentoCfg?: Preferencias["deslocamento"];
  itens: ItemAjuste[];

  reservationFeeStatus: ReservationFeeStatus;
  reservationFee: number;
}

export interface ResumoLocacao {
  // Valor "de tabela" dos disparos/mentoria, sem o custo negociado.
  subtotalTabela: number;
  // Valor efetivo do produto (disparos ou mentoria), já considerando o
  // custo negociado quando houver.
  subtotalProduto: number;
  economiaCustoManual: number; // subtotalTabela - subtotalProduto, só faz sentido em modo disparo com override
  valorDeslocamento: number;
  totalItensMais: number;
  totalItensMenos: number;
  // Taxa de reserva já paga antes (abate o que falta cobrar).
  creditoTaxa: number;
  // Taxa de reserva paga junto com a locação, agora. Regra do dono: ela vira
  // crédito, ou seja, faz parte do valor da locação e não vem em cima. O total
  // a pagar continua sendo o valor bruto; a taxa é só a parte dele que entra
  // como lançamento próprio.
  taxaACobrarAgora: number;
  // O que vira o `calculated_value` da locação (rentals.calculated_value):
  // o valor BRUTO, sem descontar a taxa de reserva. O banco desconta a taxa
  // paga por conta própria (view rentals_situacao_pagamento: saldo = valor
  // - taxa paga - pagamentos), então gravar o valor já líquido descontaria
  // a taxa duas vezes.
  valorBruto: number;
  // O que o cliente deve pela locação em si, fora a taxa: bruto menos a taxa
  // (já paga ou cobrada agora). Vira pagamento de locação (rental_payments).
  valorLocacao: number;
  // valorLocacao + taxaACobrarAgora. Com taxa já paga é bruto menos a taxa;
  // com taxa cobrada agora é o bruto inteiro (a taxa vai dentro dele).
  totalAPagarAgora: number;
}

/**
 * "Cobrar taxa de reserva agora": o cliente paga o total de uma vez, mas a
 * taxa vira lançamento próprio (definir_taxa_agendamento) e já entra no banco
 * como crédito da locação. Os pagamentos lançados na locação precisam então
 * valer só o que passa da taxa, senão o banco recusa por passar do saldo. A
 * taxa sai das primeiras linhas, na ordem em que foram digitadas. Devolve as
 * linhas para registrar na locação e quanto da taxa não foi coberto.
 */
export function descontarTaxaDosPagamentos<T extends { valor: number }>(
  pagamentos: T[],
  taxa: number
): { linhas: T[]; taxaNaoCoberta: number } {
  let restante = round2(Math.max(0, taxa));
  const linhas: T[] = [];
  for (const p of pagamentos) {
    if (!(p.valor > 0)) continue;
    const abate = Math.min(restante, p.valor);
    restante = round2(restante - abate);
    const valor = round2(p.valor - abate);
    if (valor > 0) linhas.push({ ...p, valor });
  }
  return { linhas, taxaNaoCoberta: restante };
}

/**
 * Contagem inicial e final do equipamento. A menor é sempre a inicial e a
 * maior a final, na ordem em que forem digitadas: os disparos são a diferença
 * entre as duas. `invertidas` avisa que a ordem digitada estava ao contrário.
 */
export function ordenarContagens(
  a: number,
  b: number
): { inicial: number; final: number; disparos: number; invertidas: boolean } {
  const inicial = Math.min(a, b);
  const final = Math.max(a, b);
  return { inicial, final, disparos: final - inicial, invertidas: a > b };
}

/**
 * Valor dos disparos (ou da mentoria) que serve de base para o desconto em
 * porcentagem: só o que foi cobrado pelos disparos, já considerando o custo
 * por disparo negociado quando houver. Aluguel, deslocamento e outros itens
 * não entram na base.
 */
export function valorDosDisparos(input: {
  isMentoria: boolean;
  shots: number;
  pricing: { totalValue: number; porHora?: { valorMembranas: number } } | null;
  mentoriaPricing: { totalValue: number } | null;
  custoManualPorDisparo: number | null;
}): number {
  if (input.isMentoria) return input.mentoriaPricing?.totalValue ?? 0;
  // Disparo livre por hora: a membrana furada é reposição, fora da base do desconto.
  if (input.pricing?.porHora) return round2(input.pricing.totalValue - input.pricing.porHora.valorMembranas);
  if (input.custoManualPorDisparo != null) return round2(input.shots * input.custoManualPorDisparo);
  return input.pricing?.totalValue ?? 0;
}

export function calcularResumoLocacao(input: ResumoLocacaoInput): ResumoLocacao {
  const subtotalTabela = input.isMentoria
    ? input.mentoriaPricing?.totalValue ?? 0
    : input.pricing?.totalValue ?? 0;

  const subtotalProduto =
    !input.isMentoria && input.custoManualPorDisparo != null
      ? round2(input.shots * input.custoManualPorDisparo)
      : subtotalTabela;

  const economiaCustoManual = round2(subtotalTabela - subtotalProduto);
  const valorDeslocamento = calcularValorDeslocamento(input.kmIda, input.deslocamentoCfg);

  const totalItensMais = round2(
    input.itens.filter((i) => i.tipo === "mais").reduce((acc, i) => acc + i.valor, 0)
  );
  const totalItensMenos = round2(
    input.itens.filter((i) => i.tipo === "menos").reduce((acc, i) => acc + i.valor, 0)
  );

  const creditoTaxa = input.reservationFeeStatus === "ja_paga" ? input.reservationFee : 0;
  const taxaACobrarAgora = input.reservationFeeStatus === "cobrar_agora" ? input.reservationFee : 0;

  const bruto = subtotalProduto + valorDeslocamento + totalItensMais - totalItensMenos;
  const valorBruto = Math.max(0, round2(bruto));
  const valorLocacao = Math.max(0, round2(bruto - creditoTaxa - taxaACobrarAgora));
  const totalAPagarAgora = round2(valorLocacao + taxaACobrarAgora);

  return {
    subtotalTabela,
    subtotalProduto,
    economiaCustoManual,
    valorDeslocamento,
    totalItensMais,
    totalItensMenos,
    creditoTaxa,
    taxaACobrarAgora,
    valorBruto,
    valorLocacao,
    totalAPagarAgora,
  };
}

function fmtInt(n: number): string {
  return n.toLocaleString("pt-BR");
}
function fmtMoney(n: number): string {
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}
function fmtRate(n: number): string {
  return n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}
function fmtDate(dateStr: string): string {
  return new Date(`${dateStr}T00:00:00`).toLocaleDateString("pt-BR");
}

export interface ResumoWhatsAppInput extends ResumoLocacaoInput {
  initialCount: number;
  finalCount: number;
  patientCount: number;
  clientName: string;
  eventDate: string;
  pagamentos: PagamentoLinha[];
  // Lista de contagens (troca de ponteira/aplicador no meio do atendimento).
  // Com mais de uma, o texto mostra cada uma; com uma só ou nenhuma, usa
  // initialCount/finalCount como sempre.
  contagens?: { inicial: number; final: number; gera_credito?: boolean }[];
  // Disparos feitos de verdade (soma das contagens). `shots` passa a ser os
  // disparos cobrados, depois de usar o crédito. Sem este campo, vale `shots`.
  disparosRealizados?: number;
  // Crédito de disparos da cliente usado nesta locação.
  creditoUsado?: number;
  // Disparos das contagens marcadas que viram crédito para a próxima.
  viraCredito?: number;
  // Contas PIX da tabela contas_pix (sem elas, as de sempre).
  contasPix?: ContaPix[];
  // Locações anteriores em aberto que o dono escolheu cobrar junto (data AAAA-MM-DD e saldo).
  pendentesAnteriores?: { data: string; valor: number }[];
}

/** Linhas do disparo livre por hora (resumo de WhatsApp). */
export function linhasPorHora(h: NonNullable<RentalPricingBreakdown["porHora"]>): string[] {
  const out: string[] = [];
  if (h.inicio && h.fim) {
    const usadas = horasEntre(h.inicio, h.fim);
    out.push(`  Horário: ${h.inicio} às ${h.fim}${usadas != null ? ` (${textoHoras(usadas)})` : ""}`);
  }
  out.push(`  Pacote disparo livre ${textoHoras(h.pacoteHoras)}: ${fmtMoney(h.valorPacote)}`);
  if (h.horasExcedentes > 0) {
    out.push(`  Hora excedente: ${textoHoras(h.horasExcedentes)} x ${fmtMoney(TABELA_HORA.horaExcedente)} = ${fmtMoney(h.valorExcedente)}`);
  }
  if (h.membranas > 0) {
    out.push(`  Membrana furada: ${fmtInt(h.membranas)} x ${fmtMoney(TABELA_HORA.membrana)} = ${fmtMoney(h.valorMembranas)}`);
  }
  return out;
}

// Conta pela tabela de preços (pacote fixo, excedente, acima do limite), uma
// linha por parte, no formato do resumo do WhatsApp.
function linhasDaTabela(pricing: RentalPricingBreakdown): string[] {
  const { config } = pricing;
  const out: string[] = [];
  const h = pricing.porHora;
  if (h) {
    out.push(...linhasPorHora(h));
    // Comparação com a tabela normal: a cliente vê o desconto real.
    let normal = 0;
    try {
      normal = h.disparos > 0 ? calculateRentalValue(h.disparos, config).totalValue : 0;
    } catch {
      normal = 0;
    }
    if (normal > pricing.totalValue) {
      const desconto = Math.round((normal - pricing.totalValue) * 100) / 100;
      out.push(`  Pela tabela normal (${fmtInt(h.disparos)} disparos): ${fmtMoney(normal)}`);
      out.push(`  Desconto sobre a tabela (${Math.round((desconto / normal) * 100)}%): ${fmtMoney(desconto)}`);
    }
    return out;
  }
  const a = pricing.antiga;
  if (a) {
    if (a.minimoAplicado) out.push(`  Mínimo de ${fmtInt(TABELA_ANTIGA.minimo)} disparos (usou ${fmtInt(a.disparosUsados)})`);
    out.push(`  Tabela antiga, faixa ${a.faixa}: ${fmtInt(a.disparosCobrados)} x R$ ${fmtRate(a.taxa)} = ${fmtMoney(a.valorDisparos)}`);
    if (a.faixa === 3) out.push(`  Acima de ${fmtInt(TABELA_ANTIGA.faixa2Ate)}: isento do aluguel`);
    return out;
  }
  if (pricing.tier3Portion === 0) {
    out.push(`  Pacote fixo (até ${fmtInt(config.flatPackageLimit)}): ${fmtMoney(pricing.flatPackageValue)}`);
  }
  if (pricing.tier2Portion > 0) {
    out.push(
      `  Excedente ${fmtInt(config.flatPackageLimit + 1)}–${fmtInt(config.tier2Limit)}: ${fmtInt(
        pricing.tier2Portion
      )} x R$ ${fmtRate(config.tier2Rate)} = ${fmtMoney(pricing.tier2Value)}`
    );
  }
  if (pricing.tier3Portion > 0) {
    out.push(
      `  Acima de ${fmtInt(config.tier2Limit)} (sobre o total): ${fmtInt(pricing.tier3Portion)} x R$ ${fmtRate(
        config.tier3Rate
      )} = ${fmtMoney(pricing.tier3Value)}`
    );
  }
  return out;
}

// Monta o texto de resumo (mesmo formato do protótipo aprovado, com
// disparos/mentoria + deslocamento + itens personalizados + pagamento(s) +
// PIX), pronto para copiar ou mandar direto no WhatsApp.
export function buildResumoWhatsApp(input: ResumoWhatsAppInput, resumo: ResumoLocacao): string {
  const linhas: string[] = [];
  linhas.push(input.isMentoria ? "🌿 *HARMONIZE — Resumo de Mentoria*" : "🌿 *HARMONIZE — Resumo de Disparos*");
  linhas.push("_Locação de Equipamentos Médicos e Estéticos_");
  linhas.push("━━━━━━━━━━━━━━━━━━━━━");
  linhas.push("");

  if (input.isMentoria && input.mentoriaPricing) {
    linhas.push("👥 *PACIENTES MODELO*");
    linhas.push(`  • Quantidade: ${fmtInt(input.patientCount)}`);
    linhas.push(
      `  • Valor por paciente${input.mentoriaPricing.isParcelado ? " (parcelado no crédito até 10x)" : " (à vista)"}: ${fmtMoney(
        input.mentoriaPricing.unitValue
      )}`
    );
    linhas.push(`  ▸ *Subtotal mentoria: ${fmtMoney(resumo.subtotalProduto)}*`);
  } else if (!input.isMentoria && (input.pricing || (input.disparosRealizados ?? 0) > 0)) {
    const realizados = input.disparosRealizados ?? input.shots;
    const creditoUsado = input.creditoUsado ?? 0;
    const viraCredito = input.viraCredito ?? 0;
    const lista = input.contagens ?? [];
    linhas.push("📊 *CONTAGEM DO EQUIPAMENTO*");
    if (lista.length > 1) {
      lista.forEach((c, i) => {
        const d = Math.abs(c.final - c.inicial);
        linhas.push(
          `  • Contagem ${i + 1}: ${fmtInt(c.inicial)} → ${fmtInt(c.final)} (${fmtInt(d)} disparos${c.gera_credito ? ", vira crédito" : ""})`
        );
      });
    } else {
      linhas.push(`  • Contagem inicial: ${fmtInt(input.initialCount)}`);
      linhas.push(`  • Contagem final:   ${fmtInt(input.finalCount)}`);
    }
    linhas.push(`  • Disparos realizados: *${fmtInt(realizados)}*`);
    if (creditoUsado > 0) {
      linhas.push(`  • Crédito usado: ${fmtInt(creditoUsado)} disparos`);
      linhas.push(`  • Disparos cobrados: *${fmtInt(input.shots)}*`);
    }
    if (viraCredito > 0) {
      linhas.push(`  • Vira crédito para a próxima: ${fmtInt(viraCredito)} disparos (vale depois que esta locação for paga)`);
    }
    linhas.push("");
    linhas.push(input.pricing?.porHora ? "⏱️ *DISPARO LIVRE POR HORA*" : "💡 *VALOR DOS DISPAROS*");
    if (input.pricing?.porHora) linhas.push("  Disparos livres: contados só para controle, não entram no valor.");
    if (!input.pricing) {
      linhas.push("  Todos os disparos foram cobertos pelo crédito.");
    } else if (input.custoManualPorDisparo != null) {
      // A conta da tabela e o desconto só aparecem quando o negociado sai mais barato.
      const comDesconto = resumo.subtotalTabela > resumo.subtotalProduto;
      if (comDesconto) {
        linhas.push(...linhasDaTabela(input.pricing));
        linhas.push(`  Valor pela tabela: ${fmtMoney(resumo.subtotalTabela)}`);
      }
      linhas.push(`  🤝 Custo negociado: R$ ${fmtRate(input.custoManualPorDisparo)} / disparo`);
      linhas.push(`  ${fmtInt(input.shots)} x R$ ${fmtRate(input.custoManualPorDisparo)} = *${fmtMoney(resumo.subtotalProduto)}*`);
      if (comDesconto) {
        const pct = Math.round((resumo.economiaCustoManual / resumo.subtotalTabela) * 100);
        linhas.push(
          `  ✅ Desconto (${pct}%): ${fmtMoney(resumo.subtotalTabela)} - ${fmtMoney(resumo.subtotalProduto)} = *${fmtMoney(
            resumo.economiaCustoManual
          )}*`
        );
      }
    } else {
      linhas.push(...linhasDaTabela(input.pricing));
    }
    linhas.push(`  ▸ *Subtotal ${input.pricing?.porHora ? "da locação" : "disparos"}: ${fmtMoney(resumo.subtotalProduto)}*`);
  }

  if (resumo.valorDeslocamento > 0) {
    linhas.push("");
    linhas.push("🚗 *DESLOCAMENTO*");
    linhas.push(`  • ${fmtInt(input.kmIda)} km de ida (${fmtInt(input.kmIda * 2)} km ida e volta): + ${fmtMoney(resumo.valorDeslocamento)}`);
  }

  const itensMais = input.itens.filter((i) => i.tipo === "mais");
  if (itensMais.length > 0) {
    linhas.push("");
    linhas.push("➕ *COBRANÇAS ADICIONAIS*");
    for (const it of itensMais) linhas.push(`  • ${it.desc}: + ${fmtMoney(it.valor)}`);
    linhas.push(`  ▸ *Total de cobranças: + ${fmtMoney(resumo.totalItensMais)}*`);
  }

  const itensMenos = input.itens.filter((i) => i.tipo === "menos");
  if (itensMenos.length > 0) {
    linhas.push("");
    linhas.push("➖ *DESCONTOS*");
    for (const it of itensMenos) linhas.push(`  • ${it.desc}: - ${fmtMoney(it.valor)}`);
    linhas.push(`  ▸ *Total de descontos: - ${fmtMoney(resumo.totalItensMenos)}*`);
  }

  if (resumo.creditoTaxa > 0) {
    linhas.push("");
    linhas.push("💳 *TAXA DE RESERVA*");
    linhas.push(`  • Já paga anteriormente: - ${fmtMoney(resumo.creditoTaxa)} (creditado)`);
  }
  if (resumo.taxaACobrarAgora > 0) {
    linhas.push("");
    linhas.push("💳 *TAXA DE RESERVA*");
    linhas.push(`  • Paga agora: ${fmtMoney(resumo.taxaACobrarAgora)} (já faz parte do valor da locação, entra como crédito)`);
  }

  // Pendente de locações anteriores cobrado junto (o dono escolhe na calculadora).
  const anteriores = (input.pendentesAnteriores ?? []).filter((p) => p.valor > 0);
  const totalAnteriores = round2(anteriores.reduce((s, p) => s + p.valor, 0));
  const totalGeral = round2(resumo.totalAPagarAgora + totalAnteriores);
  if (totalAnteriores > 0) {
    linhas.push("");
    linhas.push("📌 *PENDENTE DE LOCAÇÕES ANTERIORES*");
    for (const p of anteriores) linhas.push(`  • Locação de ${fmtDate(p.data)}: + ${fmtMoney(p.valor)}`);
    linhas.push(`  ▸ *Total pendente: + ${fmtMoney(totalAnteriores)}*`);
  }

  linhas.push("");
  linhas.push("━━━━━━━━━━━━━━━━━━━━━");
  linhas.push(`💰 *TOTAL A PAGAR: ${fmtMoney(totalGeral)}*`);
  if (totalAnteriores > 0) {
    linhas.push(`  _Esta locação: ${fmtMoney(resumo.totalAPagarAgora)} + pendente anterior: ${fmtMoney(totalAnteriores)}_`);
  }
  linhas.push("━━━━━━━━━━━━━━━━━━━━━");

  const pagamentosValidos = input.pagamentos.filter((p) => p.valor > 0);
  if (pagamentosValidos.length > 0) {
    linhas.push("");
    linhas.push("💵 *PAGAMENTO*");
    for (const p of pagamentosValidos) {
      const conta = p.forma === "pix" ? contaPorCodigo(input.contasPix, p.pixConta) : null;
      const contaTxt = conta ? ` (${conta.titular})` : "";
      linhas.push(`  • ${PAYMENT_LABELS[p.forma] ?? p.forma}${contaTxt}: ${fmtMoney(p.valor)}`);
    }
    const somaPagamentos = round2(pagamentosValidos.reduce((acc, p) => acc + p.valor, 0));
    const saldo = round2(totalGeral - somaPagamentos);
    if (saldo > 0.009) {
      linhas.push(`  ▸ *Saldo em aberto: ${fmtMoney(saldo)}*`);
    }
  } else {
    linhas.push("");
    linhas.push("💵 *Fica em aberto — a receber*");
  }

  // Chave PIX de quem vai receber (só a primeira conta PIX usada, se houver)
  const contaPix = pagamentosValidos.find((p) => p.forma === "pix" && p.pixConta)?.pixConta;
  if (contaPix) {
    const p = contaPorCodigo(input.contasPix, contaPix);
    if (p) {
      linhas.push("");
      linhas.push("🔑 *PIX para pagamento*");
      linhas.push(`  Favorecido: *${p.titular}*`);
      linhas.push(`  Chave: *${p.chave}*`);
    }
  }

  linhas.push("");
  linhas.push(`📅 Data: ${fmtDate(input.eventDate)}`);
  linhas.push(`🏥 ${input.isMentoria ? "Cliente/mentorando" : "Cliente"}: ${input.clientName}`);
  linhas.push("━━━━━━━━━━━━━━━━━━━━━");

  return linhas.join("\n");
}

export { RESERVATION_FEE };
