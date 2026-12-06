import { describe, expect, it } from "vitest";
import {
  aluguelCombinado,
  formaDoRascunho,
  rascunhoDe,
  lerFormaCobranca,
  paraGravar,
  problemaFormaCobranca,
  resumoFormaCobranca,
  valorPelaFormaCobranca,
} from "./forma-cobranca";
import { DEFAULT_PRICING } from "./rental-pricing";

const eduardo = { tabela: "antiga", descontoPct: 15, aluguel: "sempre" };

describe("forma de cobrança combinada", () => {
  it("lê o jsonb e cai na tabela antiga do cadastro antigo", () => {
    expect(lerFormaCobranca(null)).toBeNull();
    expect(lerFormaCobranca(null, true)).toEqual({ tabela: "antiga", custoDisparo: null, pacoteHoras: null, descontoPct: null, aluguel: "tabela", adicionais: [] });
    expect(lerFormaCobranca(eduardo)?.aluguel).toBe("sempre");
    expect(lerFormaCobranca({ tabela: "normal", aluguel: "sempre" })).toBeNull();
    expect(lerFormaCobranca({ tabela: "hora", pacoteHoras: 7 })?.pacoteHoras).toBeNull();
    expect(lerFormaCobranca({ tabela: "normal", adicionais: [{ nome: "Aluguel", valor: 497 }, { nome: "", valor: 3 }] })?.adicionais).toEqual([{ nome: "Aluguel", valor: 497 }]);
  });

  it("grava só o que foi combinado", () => {
    expect(paraGravar(lerFormaCobranca(eduardo)!)).toEqual(eduardo);
    expect(paraGravar({ tabela: "normal" })).toBeNull();
    expect(problemaFormaCobranca({ tabela: "negociado" })).toMatch(/custo/);
    expect(problemaFormaCobranca({ tabela: "normal", adicionais: [{ nome: "x", valor: 0 }] })).toMatch(/adicional/);
  });

  it("aluguel sempre 1 vez, mesmo acima de 80.000", () => {
    expect(aluguelCombinado(0, "sempre")).toBe(497);
    expect(aluguelCombinado(497, "nenhum")).toBe(0);
    expect(aluguelCombinado(0, "tabela")).toBe(0);
  });

  it("Dr. Eduardo: tabela antiga, 15% só nos disparos, 1 aluguel", () => {
    const f = lerFormaCobranca(eduardo);
    // 50.000 x 0,10 = 5.000; -15% = 750; + 497
    expect(valorPelaFormaCobranca(50000, DEFAULT_PRICING, f)).toEqual({ disparos: 5000, desconto: 750, aluguel: 497, adicionais: 0, total: 4747 });
    // 100.000 x 0,08 = 8.000; -1.200; aluguel continua
    expect(valorPelaFormaCobranca(100000, DEFAULT_PRICING, f)?.total).toBe(7297);
    expect(resumoFormaCobranca(f!)).toBe("Tabela antiga · 15% de desconto nos disparos · sempre 1 aluguel de R$ 497,00");
  });

  it("custo negociado com adicional; por hora não sugere", () => {
    const f = lerFormaCobranca({ tabela: "negociado", custoDisparo: 0.065, adicionais: [{ nome: "Ponteira extra", valor: 200 }] });
    expect(valorPelaFormaCobranca(10000, DEFAULT_PRICING, f)?.total).toBe(850);
    expect(valorPelaFormaCobranca(10000, DEFAULT_PRICING, lerFormaCobranca({ tabela: "hora" }))).toBeNull();
  });
});

describe("rascunho da tela", () => {
  it("vai e volta", () => {
    const f = lerFormaCobranca({ tabela: "antiga", descontoPct: 15, aluguel: "sempre", adicionais: [{ nome: "Frete", valor: 150.5 }] })!;
    const r = rascunhoDe(f);
    expect(r.desconto).toBe("15");
    expect(r.adicionais[0].valor).toBe("150,5");
    expect(paraGravar(formaDoRascunho(r).forma!)).toEqual({ tabela: "antiga", descontoPct: 15, aluguel: "sempre", adicionais: [{ nome: "Frete", valor: 150.5 }] });
  });
  it("erros", () => {
    expect(formaDoRascunho({ ...rascunhoDe(null), tabela: "negociado" }).erro).toMatch(/custo/);
    expect(formaDoRascunho({ ...rascunhoDe(null), desconto: "120" }).erro).toMatch(/desconto/);
    expect(formaDoRascunho({ ...rascunhoDe(null), adicionais: [{ nome: "x", valor: "" }] }).erro).toMatch(/adicional/);
    expect(formaDoRascunho({ ...rascunhoDe(null), adicionais: [{ nome: "", valor: "" }] }).forma?.adicionais).toEqual([]);
    expect(formaDoRascunho({ ...rascunhoDe(null), tabela: "negociado", custo: "0,065" }).forma?.custoDisparo).toBe(0.065);
  });
});
