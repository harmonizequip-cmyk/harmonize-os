import { describe, expect, it } from "vitest";
import { faltandoParaNota, formatarDocumento, marcadasDeInicio, mensagemNotaFiscal, mensagemNotaFiscalJunta, somaDasLocacoes, telefoneLegivel } from "./nota-fiscal";

const cliente = {
  name: "DRA. ANA - NATAL",
  contrato_nome: "Ana Souza Estética LTDA",
  clinic_name: "Clínica Bella",
  document: "12345678000190",
  address: "Rua A, 10",
  city: "NATAL",
  state: "RN",
  email: "ana@ex.com",
  whatsapp: "84999998888",
};
const locacao = { event_date: "2026-12-05", shots: 12000, calculated_value: 1440, equipamento: "HIPRO 1" };

describe("nota fiscal", () => {
  it("monta a mensagem com os dados da cliente e o valor da locação", () => {
    const m = mensagemNotaFiscal(cliente, locacao);
    expect(m).toContain("Nome ou razão social: Ana Souza Estética LTDA");
    expect(m).toContain("Clínica: Clínica Bella");
    expect(m).toContain("CPF/CNPJ: 12.345.678/0001-90");
    expect(m).toContain("Cidade/UF: NATAL/RN");
    expect(m).toContain("WhatsApp: (84) 99999-8888");
    expect(m).toContain("Locação de equipamento (HIPRO 1) em 05/12/2026, 12.000 disparos");
    expect(m).toContain("Valor: R$ 1.440,00");
    expect(m).not.toMatch(/[—–]/);
  });

  it("marca o que não está no cadastro e usa o período de vários dias", () => {
    const m = mensagemNotaFiscal({ name: "Bia" }, { ...locacao, event_date_end: "2026-12-06", equipamento: null });
    expect(m).toContain("CPF/CNPJ: não informado");
    expect(m).toContain("em 05/12/2026 a 06/12/2026");
    expect(faltandoParaNota({ name: "Bia" })).toEqual(["CPF ou CNPJ", "endereço", "cidade", "e-mail"]);
    expect(faltandoParaNota(cliente)).toEqual([]);
  });

  it("formata documento e telefone", () => {
    expect(formatarDocumento("12345678901")).toBe("123.456.789-01");
    expect(formatarDocumento("abc")).toBe("abc");
    expect(telefoneLegivel("5583988887777")).toBe("(83) 98888-7777");
  });
});

describe("nota de várias locações juntas", () => {
  const a = { id: "a", event_date: "2026-12-02", shots: 10000, calculated_value: 1200.1, equipamento: "HIPRO 1" };
  const b = { id: "b", event_date: "2026-12-16", event_date_end: "2026-12-17", shots: 8000, calculated_value: 960.2, equipamento: "HIPRO 2" };
  const velha = { id: "c", event_date: "2026-11-20", shots: 5000, calculated_value: 600, equipamento: null };

  it("soma os valores e os disparos numa nota só", () => {
    const m = mensagemNotaFiscalJunta(cliente, [b, a]);
    expect(m).toContain("*uma nota fiscal só* somando estas 2 locações");
    expect(m.indexOf("02/12/2026")).toBeLessThan(m.indexOf("16/12/2026 a 17/12/2026"));
    expect(m).toContain("Total de disparos: 18.000");
    expect(m).toMatch(/Valor total da nota: R\$\s2\.160,30/);
    expect(somaDasLocacoes([a, b])).toBe(2160.3);
  });

  it("com uma locação só, usa a mensagem de sempre", () => {
    expect(mensagemNotaFiscalJunta(cliente, [locacao])).toBe(mensagemNotaFiscal(cliente, locacao));
  });

  it("marca de início as do mês da mais recente", () => {
    expect(marcadasDeInicio([velha, a, b])).toEqual(["a", "b"]);
    expect(marcadasDeInicio([])).toEqual([]);
  });
});
