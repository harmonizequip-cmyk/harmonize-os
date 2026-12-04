// ============================================================
// HARMONIZE OS — Cálculo de valor da locação HIPRO Day
// ============================================================
// Modelo por faixa única (não progressivo/marginal), confirmado com
// exemplos numéricos em conversa:
//   - até 20.000 disparos: pacote fixo de R$ 2.500,00
//   - de 20.001 a 80.000 disparos: TODO o excedente acima de 20.000
//     é cobrado a R$ 0,10/disparo
//     Ex: 70.000 disparos -> 2.500 + (50.000 x 0,10) = R$ 7.500,00
//   - acima de 80.000 disparos: R$ 0,07 por disparo sobre o TOTAL de
//     disparos, sem o pacote fixo (como na tabela que o dono manda ao
//     cliente; confirmado em 13/10/2026, antes era 2.500 + excedente x 0,07)
//     Ex: 90.000 disparos -> 90.000 x 0,07 = R$ 6.300,00
//
// Importante: como a faixa acima de 80.000 cobra a taxa menor sobre o
// total, existe um ponto onde disparar um pouco mais custa menos no
// total. Isso é intencional, não é bug (ver pricing-opportunity.ts).
//
// Configurável (Bloco 1): esses valores agora vivem na tabela
// `settings` do Supabase e são editáveis em Configurações. As
// constantes abaixo (DEFAULT_PRICING) só servem de fallback — para
// telas que ainda não recebem a config carregada, ou se a leitura de
// settings falhar. Toda página que já busca settings deve passar o
// PricingConfig real para calculateRentalValue.
// ============================================================

export interface PricingConfig {
  flatPackageLimit: number; // disparos incluídos no pacote fixo
  flatPackageValue: number; // valor do pacote fixo (R$)
  tier2Limit: number; // até aqui, o excedente todo é a tier2Rate
  tier2Rate: number; // R$/disparo sobre o excedente, faixa (flatPackageLimit, tier2Limit]
  tier3Rate: number; // R$/disparo sobre TODO o excedente, acima de tier2Limit
  minimumShots: number | null;
}

export const DEFAULT_PRICING: PricingConfig = {
  flatPackageLimit: 20_000,
  flatPackageValue: 2500.0,
  tier2Limit: 80_000,
  tier2Rate: 0.1,
  tier3Rate: 0.07,
  // Confirmado: não existe mínimo de disparos por sessão.
  minimumShots: null,
};

// Fallback de taxa de reserva para código que ainda não recebe o valor
// de settings.reservation_fee. Prefira sempre passar o valor real.
export const RESERVATION_FEE = 250.0;

// ------------------------------------------------------------
// Mentoria: cobrança por PACIENTE MODELO, não por disparo — modelo de
// preço totalmente diferente do HIPRO Day acima. Confirmado em
// 25/09/2026: R$1.500,00 por paciente modelo quando o pagamento é
// parcelado no crédito (até 10x), ou R$1.200,00 por paciente modelo em
// qualquer outra forma de pagamento ("à vista"). A quantidade de
// pacientes modelo por mentoria varia (normalmente 1, já aconteceu até
// 3), por isso o valor escala com essa quantidade em vez de ser fixo.
// Configurável em `settings` (mentoria_valor_avista/
// mentoria_valor_parcelado) — ver lib/settings.ts; as constantes abaixo
// só servem de fallback, igual DEFAULT_PRICING acima.
// ------------------------------------------------------------

export interface MentoriaPricingConfig {
  valorAvista: number; // por paciente modelo, em qualquer forma de pagamento exceto crédito parcelado
  valorParcelado: number; // por paciente modelo, quando payment_method = "credito" (parcelado até 10x)
}

export const DEFAULT_MENTORIA_PRICING: MentoriaPricingConfig = {
  valorAvista: 1200.0,
  valorParcelado: 1500.0,
};

export interface MentoriaPricingBreakdown {
  patientCount: number;
  unitValue: number;
  totalValue: number;
  isParcelado: boolean;
  config: MentoriaPricingConfig;
}

export class MentoriaPricingError extends Error {}

/**
 * Calcula o valor de uma mentoria a partir da quantidade de pacientes
 * modelo e da forma de pagamento escolhida. "credito" usa o valor
 * parcelado (até 10x); qualquer outra forma de pagamento usa o valor à
 * vista. Lança MentoriaPricingError se a quantidade for inválida.
 */
export function calculateMentoriaValue(
  patientCount: number,
  paymentMethod: string,
  config: MentoriaPricingConfig = DEFAULT_MENTORIA_PRICING
): MentoriaPricingBreakdown {
  if (!Number.isFinite(patientCount) || patientCount <= 0) {
    throw new MentoriaPricingError("Quantidade de pacientes modelo deve ser um número positivo.");
  }
  const isParcelado = paymentMethod === "credito";
  const unitValue = isParcelado ? config.valorParcelado : config.valorAvista;
  const totalValue = round2(unitValue * patientCount);

  return { patientCount, unitValue, totalValue, isParcelado, config };
}

export interface RentalPricingBreakdown {
  shots: number;
  flatPackagePortion: number; // disparos cobertos pelo pacote fixo
  tier2Portion: number; // disparos cobrados a tier2Rate (0 se estiver na faixa 3)
  tier3Portion: number; // disparos cobrados a tier3Rate: o total, na faixa 3 (0 na faixa 1 ou 2)
  flatPackageValue: number;
  tier2Value: number;
  tier3Value: number;
  totalValue: number;
  // Tabela antiga (aluguel + valor por disparo), quando a locação usa ela.
  // Sem este campo, é a tabela nova (a de Configurações).
  antiga?: DetalheTabelaAntiga;
  // Disparo livre por hora (pacote de horas), quando a locação usa ele.
  porHora?: DetalhePorHora;
  // Carrega a config usada neste cálculo, para quem só tem o breakdown
  // em mãos (ex: montagem do resumo de WhatsApp) conseguir descrever as
  // faixas corretamente sem precisar receber o config de novo.
  config: PricingConfig;
}

export class RentalPricingError extends Error {}

/**
 * Calcula o valor de uma locação HIPRO Day a partir da quantidade de disparos.
 * Lança RentalPricingError se a quantidade for inválida ou abaixo do mínimo
 * (quando config.minimumShots estiver configurado).
 *
 * `config` é opcional e cai em DEFAULT_PRICING quando omitido — sempre que
 * possível, busque o valor real em `settings` (ver lib/settings.ts) e passe
 * aqui, para respeitar o que foi configurado em vez do fallback fixo.
 */
export function calculateRentalValue(shots: number, config: PricingConfig = DEFAULT_PRICING): RentalPricingBreakdown {
  if (!Number.isFinite(shots) || shots <= 0) {
    throw new RentalPricingError("Quantidade de disparos deve ser um número positivo.");
  }
  if (config.minimumShots !== null && shots < config.minimumShots) {
    throw new RentalPricingError(`Quantidade mínima de disparos é ${config.minimumShots.toLocaleString("pt-BR")}.`);
  }

  const flatPackagePortion = shots > config.tier2Limit ? 0 : Math.min(shots, config.flatPackageLimit);
  const excess = Math.max(0, shots - config.flatPackageLimit);

  let tier2Portion = 0;
  let tier3Portion = 0;

  if (shots > config.tier2Limit) {
    // Acima do limite 2: a taxa menor vale sobre o total de disparos, sem pacote fixo.
    tier3Portion = shots;
  } else if (shots > config.flatPackageLimit) {
    // Entre o pacote fixo e o limite 2: todo o excedente vai para a taxa intermediária.
    tier2Portion = excess;
  }

  const flatPackageValue = tier3Portion > 0 ? 0 : config.flatPackageValue;
  const tier2Value = round2(tier2Portion * config.tier2Rate);
  const tier3Value = round2(tier3Portion * config.tier3Rate);

  const totalValue = round2(flatPackageValue + tier2Value + tier3Value);

  return {
    shots,
    flatPackagePortion,
    tier2Portion,
    tier3Portion,
    flatPackageValue,
    tier2Value,
    tier3Value,
    totalValue,
    config,
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

// ------------------------------------------------------------
// TABELA ANTIGA (pedido do dono, 07/11/2026): ainda vale para algumas
// clientes (clients.tabela_antiga) e pode ser marcada na calculadora.
//   - aluguel de R$ 497,00, à parte (não vira crédito), mais os disparos;
//   - até 40.000: R$ 0,12; de 40.001 a 80.000: R$ 0,10; acima de 80.000:
//     R$ 0,08 e isento do aluguel;
//   - a taxa da faixa vale sobre TODOS os disparos (não é faixa a faixa);
//   - mínimo de 15.000: usou menos, cobra 15.000.
// Fixa no código de propósito (é tabela legada, não editável).
// ------------------------------------------------------------

export const TABELA_ANTIGA = {
  aluguel: 497,
  minimo: 15_000,
  faixa1Ate: 40_000,
  faixa1Taxa: 0.12,
  faixa2Ate: 80_000,
  faixa2Taxa: 0.1,
  faixa3Taxa: 0.08,
} as const;

export interface DetalheTabelaAntiga {
  /** Disparos feitos (antes do mínimo). */
  disparosUsados: number;
  /** Disparos cobrados (o mínimo, se usou menos). */
  disparosCobrados: number;
  minimoAplicado: boolean;
  faixa: 1 | 2 | 3;
  taxa: number;
  /** Aluguel desta locação: R$ 497,00, ou 0 acima de 80.000 (isento). */
  aluguel: number;
  /** Valor só dos disparos (sem o aluguel). */
  valorDisparos: number;
}

export function calcularTabelaAntiga(shots: number, config: PricingConfig = DEFAULT_PRICING): RentalPricingBreakdown {
  if (!Number.isFinite(shots) || shots <= 0) {
    throw new RentalPricingError("Quantidade de disparos deve ser um número positivo.");
  }
  const t = TABELA_ANTIGA;
  const cobrados = Math.max(shots, t.minimo);
  const faixa: 1 | 2 | 3 = cobrados <= t.faixa1Ate ? 1 : cobrados <= t.faixa2Ate ? 2 : 3;
  const taxa = faixa === 1 ? t.faixa1Taxa : faixa === 2 ? t.faixa2Taxa : t.faixa3Taxa;
  const valorDisparos = round2(cobrados * taxa);
  const aluguel = faixa === 3 ? 0 : t.aluguel;
  return {
    shots,
    flatPackagePortion: 0,
    tier2Portion: 0,
    tier3Portion: 0,
    flatPackageValue: 0,
    tier2Value: 0,
    tier3Value: 0,
    // Só os disparos: o aluguel entra à parte (campo Aluguel da calculadora).
    totalValue: valorDisparos,
    antiga: { disparosUsados: shots, disparosCobrados: cobrados, minimoAplicado: cobrados > shots, faixa, taxa, aluguel, valorDisparos },
    config,
  };
}

/** Calcula pela tabela escolhida: a nova (Configurações) ou a antiga. */
export function calcularLocacao(shots: number, config: PricingConfig = DEFAULT_PRICING, tabelaAntiga = false): RentalPricingBreakdown {
  return tabelaAntiga ? calcularTabelaAntiga(shots, config) : calculateRentalValue(shots, config);
}

/** Valor total pela tabela, já com o aluguel da tabela antiga. */
export function valorTotalDaTabela(b: RentalPricingBreakdown): number {
  return round2(b.totalValue + (b.antiga?.aluguel ?? 0));
}

// ------------------------------------------------------------
// DISPARO LIVRE POR HORA (pedido do dono, 04/12/2026): o dono escolhe,
// locação a locação, cobrar pelo tempo em vez dos disparos.
//   - pacotes: 4 h R$ 2.500, 6 h R$ 3.000, 10 h R$ 4.500 (o que a cliente combinou);
//   - hora excedente do equipamento: R$ 250 (proporcional ao tempo digitado;
//     pelo horário, arredondada para cima na meia hora);
//   - membrana furada: R$ 280 cada.
// Os disparos continuam contados (desgaste das ponteiras), mas não entram no valor.
// Fixa no código, como a tabela antiga.
// ------------------------------------------------------------

export const TABELA_HORA = {
  pacotes: [
    { horas: 4, valor: 2500 },
    { horas: 6, valor: 3000 },
    { horas: 10, valor: 4500 },
  ],
  horaExcedente: 250,
  membrana: 280,
} as const;

export interface EscolhaPorHora {
  /** Horas do pacote combinado (4, 6 ou 10). */
  pacoteHoras: number;
  /** Horas além do pacote (aceita meia hora). */
  horasExcedentes: number;
  /** Membranas furadas. */
  membranas: number;
  /** Horário do atendimento ("08:00"), só para mostrar. */
  inicio?: string;
  fim?: string;
}

export interface DetalhePorHora extends EscolhaPorHora {
  valorPacote: number;
  valorExcedente: number;
  valorMembranas: number;
  /** Disparos feitos (só registro, não cobrados). */
  disparos: number;
}

export function pacoteHora(horas: number) {
  return TABELA_HORA.pacotes.find((p) => p.horas === horas) ?? null;
}

export function calcularPorHora(shots: number, escolha: EscolhaPorHora, config: PricingConfig = DEFAULT_PRICING): RentalPricingBreakdown {
  const pacote = pacoteHora(escolha.pacoteHoras);
  if (!pacote) throw new RentalPricingError("Escolha o pacote de horas.");
  const horasExcedentes = Math.max(0, Number.isFinite(escolha.horasExcedentes) ? escolha.horasExcedentes : 0);
  const membranas = Math.max(0, Math.floor(Number.isFinite(escolha.membranas) ? escolha.membranas : 0));
  const valorExcedente = round2(horasExcedentes * TABELA_HORA.horaExcedente);
  const valorMembranas = round2(membranas * TABELA_HORA.membrana);
  return {
    shots: Math.max(0, shots || 0),
    flatPackagePortion: 0,
    tier2Portion: 0,
    tier3Portion: 0,
    flatPackageValue: 0,
    tier2Value: 0,
    tier3Value: 0,
    totalValue: round2(pacote.valor + valorExcedente + valorMembranas),
    porHora: {
      pacoteHoras: pacote.horas,
      horasExcedentes,
      membranas,
      valorPacote: pacote.valor,
      valorExcedente,
      valorMembranas,
      disparos: Math.max(0, shots || 0),
      ...(escolha.inicio && escolha.fim ? { inicio: escolha.inicio, fim: escolha.fim } : {}),
    },
    config,
  };
}

/** "08:00" -> minutos do dia; inválido -> null. */
function minutosDoHorario(h: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((h || "").trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  return hh * 60 + mm;
}

/** Horas entre dois horários ("08:00" e "15:30" = 7,5). Fim antes do início passa da meia-noite. */
export function horasEntre(inicio: string, fim: string): number | null {
  const a = minutosDoHorario(inicio);
  const b = minutosDoHorario(fim);
  if (a == null || b == null) return null;
  let d = b - a;
  if (d <= 0) d += 24 * 60;
  return Math.round((d / 60) * 100) / 100;
}

/** Horas que passaram do pacote, arredondadas para cima na meia hora (4h10 num pacote de 4 h = 0,5). */
export function excedenteDoPacote(horasUsadas: number, pacoteHoras: number): number {
  const passou = horasUsadas - pacoteHoras;
  if (!(passou > 0.001)) return 0;
  return Math.ceil(passou * 2 - 0.001) / 2;
}

/**
 * Para as horas usadas, o pacote que sai mais barato (pacote + excedente).
 * Serve de dica: o valor cobrado é sempre o do pacote que a cliente combinou.
 */
export function pacoteMaisBarato(horasUsadas: number): { pacoteHoras: number; valor: number } {
  let melhor = { pacoteHoras: TABELA_HORA.pacotes[0].horas as number, valor: Infinity };
  for (const p of TABELA_HORA.pacotes) {
    const valor = round2(p.valor + excedenteDoPacote(horasUsadas, p.horas) * TABELA_HORA.horaExcedente);
    // Empate: fica o pacote maior (menos hora avulsa).
    if (valor <= melhor.valor) melhor = { pacoteHoras: p.horas, valor };
  }
  return melhor;
}

/** "1,5 h", "4 h". */
export function textoHoras(h: number): string {
  return `${h.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} h`;
}
