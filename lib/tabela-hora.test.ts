import { describe, expect, it } from "vitest";
import { calcularPorHora, excedenteDoPacote, horasEntre, pacoteMaisBarato, TABELA_HORA, valorTotalDaTabela } from "./rental-pricing";

describe("disparo livre por hora", () => {
  it("pacotes da tabela do dono", () => {
    expect(TABELA_HORA.pacotes.map((p) => [p.horas, p.valor])).toEqual([[4, 2500], [6, 3000], [10, 4500]]);
    expect(TABELA_HORA.horaExcedente).toBe(250);
    expect(TABELA_HORA.membrana).toBe(280);
  });

  it("só o pacote, os disparos não entram no valor", () => {
    const b = calcularPorHora(60000, { pacoteHoras: 6, horasExcedentes: 0, membranas: 0 });
    expect(b.totalValue).toBe(3000);
    expect(b.porHora?.disparos).toBe(60000);
    expect(valorTotalDaTabela(b)).toBe(3000);
  });

  it("pacote + horas excedentes + membrana", () => {
    const b = calcularPorHora(10000, { pacoteHoras: 4, horasExcedentes: 1.5, membranas: 1 });
    expect(b.porHora?.valorExcedente).toBe(375);
    expect(b.porHora?.valorMembranas).toBe(280);
    expect(b.totalValue).toBe(2500 + 375 + 280);
  });

  it("pacote inválido dá erro", () => {
    expect(() => calcularPorHora(1, { pacoteHoras: 5, horasExcedentes: 0, membranas: 0 })).toThrow();
  });

  it("horas entre horários", () => {
    expect(horasEntre("08:00", "15:30")).toBe(7.5);
    expect(horasEntre("8:15", "12:15")).toBe(4);
    expect(horasEntre("22:00", "02:00")).toBe(4);
    expect(horasEntre("x", "10:00")).toBeNull();
  });

  it("excedente arredonda para cima na meia hora", () => {
    expect(excedenteDoPacote(4, 4)).toBe(0);
    expect(excedenteDoPacote(3, 4)).toBe(0);
    expect(excedenteDoPacote(4 + 10 / 60, 4)).toBe(0.5);
    expect(excedenteDoPacote(4.5, 4)).toBe(0.5);
    expect(excedenteDoPacote(4 + 40 / 60, 4)).toBe(1);
  });

  it("pacote mais barato para as horas usadas", () => {
    expect(pacoteMaisBarato(4)).toEqual({ pacoteHoras: 4, valor: 2500 });
    expect(pacoteMaisBarato(5)).toEqual({ pacoteHoras: 4, valor: 2750 });
    expect(pacoteMaisBarato(6)).toEqual({ pacoteHoras: 6, valor: 3000 });
    expect(pacoteMaisBarato(8)).toEqual({ pacoteHoras: 6, valor: 3500 });
    expect(pacoteMaisBarato(10)).toEqual({ pacoteHoras: 6, valor: 4000 });
    // Com a tabela de 04/12/2026, 6 h + horas avulsas sempre sai mais barato que o de 10 h.
    expect(pacoteMaisBarato(12)).toEqual({ pacoteHoras: 6, valor: 4500 });
  });
});

import { descreverFaixa } from "./calculo-image";
import { linhasPorHora, valorDosDisparos } from "./rental-calculator";

describe("disparo livre por hora nas telas", () => {
  const b = calcularPorHora(42000, { pacoteHoras: 6, horasExcedentes: 1, membranas: 1, inicio: "08:00", fim: "14:40" });
  it("linhas do resumo do WhatsApp", () => {
    const l = linhasPorHora(b.porHora!).join("\n");
    expect(l).toContain("Horário: 08:00 às 14:40 (6,67 h)");
    expect(l).toContain("Pacote disparo livre 6 h");
    expect(l).toContain("Hora excedente: 1 h");
    expect(l).toContain("Membrana furada: 1 x");
  });
  it("imagem do cálculo", () => {
    const f = descreverFaixa(b, null, 42000);
    expect(f.faixaTitulo).toBe("DISPARO LIVRE POR HORA");
    expect(f.valorDisparos).toBe(3000 + 250 + 280);
    expect(f.faixaLinhas).toContain("42.000 disparos livres (não cobrados)");
    // Comparação com a tabela normal (desconto real).
    expect(f.faixaLinhas.at(-1)).toBe("Desconto (25%): R$ 4.700,00 - R$ 3.530,00 = R$ 1.170,00");
    expect(f.tabelaValor).toBe(4700);
  });
  it("desconto em % não incide sobre a membrana", () => {
    expect(valorDosDisparos({ isMentoria: false, shots: 42000, pricing: b, mentoriaPricing: null, custoManualPorDisparo: null })).toBe(3250);
  });
});
