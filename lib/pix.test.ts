import { describe, expect, it } from "vitest";
import { chaveParaCodigo, cidadeParaCodigo, crc16, pixCopiaECola } from "./pix";

describe("Pix copia e cola", () => {
  it("CRC16 do exemplo do manual do BR Code (Banco Central)", () => {
    const base = "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***6304";
    expect(crc16(base)).toBe("1D3D");
  });

  it("monta o código com valor, nome e cidade sem acento", () => {
    const c = pixCopiaECola({ chave: "Harmonizequip@gmail.com", tipo: "email", nome: "Harmonize Bella Prime LTDA", cidade: "João Pessoa/PB", valor: 250 });
    expect(c).toContain("0014br.gov.bcb.pix0123harmonizequip@gmail.com");
    expect(c).toContain("5406250.00");
    expect(c).toContain("5925HARMONIZE BELLA PRIME LT");
    expect(c).toContain("6011JOAO PESSOA");
    expect(c).toContain("62070503***6304");
    expect(c.slice(-4)).toBe(crc16(c.slice(0, -4)));
  });

  it("chaves e cidade", () => {
    expect(chaveParaCodigo("cnpj", "41.107.803/0001-27")).toBe("41107803000127");
    expect(chaveParaCodigo("telefone", "(83) 99999-1234")).toBe("+5583999991234");
    expect(chaveParaCodigo("telefone", "+55 83 99999-1234")).toBe("+5583999991234");
    expect(cidadeParaCodigo("")).toBe("BRASIL");
    expect(pixCopiaECola({ chave: "x", nome: "A", valor: null })).not.toContain("5406");
  });
});
