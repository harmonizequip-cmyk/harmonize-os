import { describe, expect, it } from "vitest";
import { linhasRecibo } from "./calculo-image";
import { contaDaFaixa, montarDadosExtrato, type LocacaoExtrato } from "./extrato-locacoes";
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

  it("não inventa a conta quando o valor não bate (desconto, itens)", () => {
    expect(contaDaFaixa({ ...out, valor: 2000 }, DEFAULT_PRICING, false)).toBeNull();
    const d = montarDadosExtrato({ cliente: null, locacoes: [{ ...out, valor: 2000, saldo: 1000 }], pricing: DEFAULT_PRICING, hoje: "2026-11-28" });
    expect(linhasRecibo(d).some((l) => l.rotulo === "Valor combinado da locação")).toBe(true);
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
