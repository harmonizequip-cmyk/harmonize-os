import { describe, expect, it } from "vitest";
import { descontoMaximo, lerDesconto, linhaDoDesconto, notasComDesconto } from "./desconto-locacao";

describe("desconto depois de finalizar", () => {
  it("máximo é o que falta, sem ficar abaixo do recebido", () => {
    expect(descontoMaximo(2000, 1500, 500)).toBe(500);
    // Deslocamento à parte no saldo: o valor da locação só pode descer até o recebido.
    expect(descontoMaximo(2000, 1900, 300)).toBe(100);
    expect(descontoMaximo(2000, 2000, 0)).toBe(0);
  });

  it("lê reais e porcentagem sobre o valor", () => {
    expect(lerDesconto("200", "reais", 2000)).toBe(200);
    expect(lerDesconto("150,50", "reais", 2000)).toBe(150.5);
    expect(lerDesconto("10", "porcento", 2345)).toBe(234.5);
    expect(lerDesconto("0", "reais", 2000)).toBeNull();
    expect(lerDesconto("120", "porcento", 2000)).toBeNull();
    expect(lerDesconto("abc", "reais", 2000)).toBeNull();
  });

  it("escreve a linha e junta nas observações", () => {
    const l = linhaDoDesconto(200, 2000, "06/12/2026", "cliente antiga", 10);
    expect(l).toBe("Desconto de R$ 200,00 (10%) dado em 06/12/2026, depois de finalizada: valor R$ 2.000,00 passou a R$ 1.800,00. Motivo: cliente antiga");
    expect(notasComDesconto(null, "x")).toBe("x");
    expect(notasComDesconto("antes ", "x")).toBe("antes\nx");
  });
});
