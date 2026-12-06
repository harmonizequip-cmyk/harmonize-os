import { describe, expect, it } from "vitest";

const n = (t: string) => t.replace(/\u00a0/g, " ");
import { lerValorPromessa, mensagemLembretePromessa, rotuloPromessa, situacaoPromessa, valorPrometido } from "./promessa-pagamento";

const total = { data: "2026-12-10", valor: null, saldo_na_hora: 1000 };
const parcial = { data: "2026-12-10", valor: 400, saldo_na_hora: 1000 };

describe("situacaoPromessa", () => {
  it("aguarda antes da data", () => {
    expect(situacaoPromessa(total, 0, 1000, "2026-12-06")).toEqual({ tipo: "aguardando", dias: 4 });
  });
  it("vence hoje e atrasa", () => {
    expect(situacaoPromessa(total, 0, 1000, "2026-12-10")).toEqual({ tipo: "hoje" });
    expect(situacaoPromessa(total, 0, 1000, "2026-12-13")).toEqual({ tipo: "atrasada", dias: 3 });
  });
  it("parcial cumprida quando pagou o combinado", () => {
    expect(situacaoPromessa(parcial, 400, 600, "2026-12-12").tipo).toBe("cumprida");
    expect(situacaoPromessa(parcial, 150, 850, "2026-12-12")).toEqual({ tipo: "parte", pago: 150 });
  });
  it("total cumprida quando não deve mais", () => {
    expect(situacaoPromessa(total, 300, 0, "2026-12-12").tipo).toBe("cumprida");
    expect(valorPrometido(total)).toBe(1000);
  });
});

describe("textos", () => {
  it("selo", () => {
    expect(n(rotuloPromessa(parcial, { tipo: "aguardando", dias: 4 }).texto)).toBe("Vai pagar R$ 400,00 em 10/12/2026");
    expect(rotuloPromessa(total, { tipo: "atrasada", dias: 1 }).tom).toBe("ruim");
  });
  it("lembrete", () => {
    const m = n(mensagemLembretePromessa("Olá, Dra. Ana!", parcial, "2026-12-10"));
    expect(m).toContain("o pagamento de R$ 400,00 hoje.");
    expect(m).not.toContain("—");
  });
  it("lê valor", () => {
    expect(lerValorPromessa("1.250,50")).toBe(1250.5);
    expect(lerValorPromessa("1.250")).toBe(1250);
    expect(lerValorPromessa("500")).toBe(500);
    expect(lerValorPromessa("0")).toBeNull();
    expect(lerValorPromessa("")).toBeNull();
  });
});
