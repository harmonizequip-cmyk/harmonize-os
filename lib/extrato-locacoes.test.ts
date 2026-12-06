import { describe, expect, it } from "vitest";
import { linhasRecibo } from "./calculo-image";
import { lerFormaCobranca } from "./forma-cobranca";
import { contaDaFaixa, lerNotaPorHora, montarDadosExtrato, type LocacaoExtrato } from "./extrato-locacoes";
import { DEFAULT_PRICING } from "./rental-pricing";

const out: LocacaoExtrato = { id: "a", data: "2026-10-15", disparos: 36142, valor: 2349.23, custoManual: 0.065, totalPago: 1000, saldo: 1349.23, equipamento: "HIPRO 1" };
const nov: LocacaoExtrato = { id: "b", data: "2026-11-20", dataFim: "2026-11-25", disparos: 100635, valor: 6541.28, custoManual: 0.065, saldo: 6541.28, equipamento: "HIPRO 2" };

describe("conta em aberto", () => {
  it("soma o que falta de cada locação, da mais antiga para a mais nova", () => {
    const d = montarDadosExtrato({ cliente: "Dra. Ana", locacoes: [nov, out], pricing: DEFAULT_PRICING, hoje: "2026-11-28" });
    expect(d.total).toBe(7890.51);
    expect(d.disparos).toBe(136777);
    const linhas = linhasRecibo(d);
    const secoes = linhas.filter((l) => l.tipo === "secao").map((l) => l.rotulo);
    expect(secoes).toEqual(["Locação de 15/10/2026 · HIPRO 1", "Locação de 20/11 a 25/11/2026 · HIPRO 2"]);
    expect(linhas.some((l) => l.rotulo === "Já pago" && l.valor === "-R$ 1.000,00")).toBe(true);
    expect(linhas.at(-1)).toMatchObject({ tipo: "total", valor: "R$ 7.890,51" });
  });

  it("mostra a conta do custo negociado quando bate com o valor gravado", () => {
    expect(contaDaFaixa(out, DEFAULT_PRICING, false)?.[0]).toContain("36.142 disparos x");
  });

  it("valor abaixo da conta vira desconto; acima, acréscimo", () => {
    const conta = contaDaFaixa({ ...out, valor: 2000 }, DEFAULT_PRICING, false)!;
    expect(conta.at(-1)).toBe("Desconto (15%): R$ 2.349,23 - R$ 2.000,00 = -R$ 349,23");
    const d = montarDadosExtrato({ cliente: null, locacoes: [{ ...out, valor: 2000, saldo: 1000 }], pricing: DEFAULT_PRICING, hoje: "2026-11-28" });
    const linhas = linhasRecibo(d);
    expect(linhas.some((l) => l.rotulo === "Valor da locação" && l.valor === "R$ 2.000,00")).toBe(true);
    expect(linhas.some((l) => l.rotulo === "Desconto (15%)" && l.valor === "-R$ 349,23")).toBe(true);
    expect(contaDaFaixa({ ...out, valor: 2500 }, DEFAULT_PRICING, false)?.at(-1)).toBe("Acréscimo combinado: R$ 150,77");
  });

  it("sem disparos, valor combinado", () => {
    const d = montarDadosExtrato({ cliente: null, locacoes: [{ ...out, disparos: 0, saldo: 1000 }], pricing: DEFAULT_PRICING, hoje: "2026-11-28" });
    expect(linhasRecibo(d).some((l) => l.rotulo === "Valor combinado da locação")).toBe(true);
  });

  it("disparo livre por hora: conta pelo pacote das observações, com o desconto dado", () => {
    const notas = "Disparo livre por hora: pacote de 10 h, das 08:30 às 00:58, 6,5 h excedente(s)";
    expect(lerNotaPorHora(notas)).toEqual({ pacoteHoras: 10, horasExcedentes: 6.5, membranas: 0, inicio: "08:30", fim: "00:58" });
    expect(lerNotaPorHora("x, 2 membrana(s) furada(s)")).toBeNull();
    const conta = contaDaFaixa({ ...out, custoManual: null, disparos: 357137, valor: 5700, notas }, DEFAULT_PRICING, false)!;
    expect(conta).toContain("Pacote de 10 h: R$ 4.500,00");
    expect(conta).toContain("Hora excedente: 6,5 h x R$ 250,00 = R$ 1.625,00");
    expect(conta.at(-1)).toBe("Desconto (7%): R$ 6.125,00 - R$ 5.700,00 = -R$ 425,00");
    const d = montarDadosExtrato({ cliente: null, locacoes: [{ ...out, custoManual: null, disparos: 357137, valor: 5700, totalPago: 2000, saldo: 3700, notas }], pricing: DEFAULT_PRICING, hoje: "2026-12-06" });
    const linhas = linhasRecibo(d);
    expect(linhas.some((l) => l.rotulo === "Valor pela tabela normal" && l.valor === "R$ 24.999,59")).toBe(true);
    expect(linhas.some((l) => l.rotulo === "Desconto real sobre a tabela (77%)" && l.valor === "-R$ 19.299,59")).toBe(true);
    const m = lerNotaPorHora("Disparo livre por hora: pacote de 4 h, 2 membrana(s) furada(s)");
    expect(m).toEqual({ pacoteHoras: 4, horasExcedentes: 0, membranas: 2 });
  });

  it("deslocamento à parte entra; incluso não repete", () => {
    const comDesloc = montarDadosExtrato({ cliente: null, locacoes: [{ ...out, valorDeslocamento: 200, kmIda: 150, saldo: 1549.23 }], pricing: DEFAULT_PRICING, hoje: "2026-11-28" });
    expect(linhasRecibo(comDesloc).some((l) => l.rotulo === "Deslocamento (150 km de ida)")).toBe(true);
    const incluso = montarDadosExtrato({ cliente: null, locacoes: [{ ...out, valorDeslocamento: 200, deslocamentoIncluso: true }], pricing: DEFAULT_PRICING, hoje: "2026-11-28" });
    expect(linhasRecibo(incluso).some((l) => l.rotulo.startsWith("Deslocamento"))).toBe(false);
  });

  it("locação sem saldo fica de fora", () => {
    const d = montarDadosExtrato({ cliente: null, locacoes: [out, { ...nov, saldo: 0 }], pricing: DEFAULT_PRICING, hoje: "2026-11-28" });
    expect(d.total).toBe(1349.23);
  });
});

describe("conta em aberto com a forma combinada", () => {
  it("Dr. Eduardo: tabela antiga, 15% nos disparos e 1 aluguel acima de 80.000", () => {
    const forma = lerFormaCobranca({ tabela: "antiga", descontoPct: 15, aluguel: "sempre" });
    // 100.000 x 0,08 = 8.000; -1.200; + 497 = 7.297
    const l: LocacaoExtrato = { id: "e", data: "2026-12-01", disparos: 100000, valor: 7297, saldo: 7297 };
    const conta = contaDaFaixa(l, DEFAULT_PRICING, true, forma)!;
    expect(conta).toEqual(["100.000 disparos x R$ 0,08 = R$ 8.000,00", "Desconto (15%): sobre R$ 8.000,00 = -R$ 1.200,00", "Aluguel do equipamento: R$ 497,00"]);
  });
});
