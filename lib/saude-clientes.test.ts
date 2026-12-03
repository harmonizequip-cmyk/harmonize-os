import { describe, expect, it } from "vitest";
import { mensagemSaude, saudeDasClientes, sinaisDaCliente, sugestaoDaSaude, type LocacaoSaude } from "./saude-clientes";

const loc = (event_date: string, shots: number, pago_em: string | null = event_date, saldo = 0): LocacaoSaude => ({ client_id: "a", event_date, shots, pago_em, saldo });
const hoje = "2026-12-03";

describe("sinaisDaCliente", () => {
  it("disparos caindo: média das 2 últimas até 60% das anteriores", () => {
    const s = sinaisDaCliente([loc("2026-09-12", 52940), loc("2026-09-19", 16116), loc("2026-11-03", 20024)], true, hoje);
    expect(s.map((x) => x.tipo)).toEqual(["disparos_caindo"]);
    expect(s[0].titulo).toBe("Disparos caindo 66%");
  });
  it("crescendo", () => {
    const s = sinaisDaCliente([loc("2026-09-01", 10000), loc("2026-10-01", 20000), loc("2026-11-01", 22000)], true, hoje);
    expect(s[0].tipo).toBe("crescendo");
  });
  it("ritmo lento só sem reserva futura", () => {
    const l = [loc("2026-08-01", 20000), loc("2026-08-21", 20000), loc("2026-09-10", 20000)];
    expect(sinaisDaCliente(l, false, hoje).map((x) => x.tipo)).toEqual(["ritmo_lento"]);
    expect(sinaisDaCliente(l, true, hoje)).toEqual([]);
  });
  it("ritmo exige no mínimo 30 dias", () => {
    const l = [loc("2026-11-01", 20000), loc("2026-11-08", 20000), loc("2026-11-15", 20000)];
    expect(sinaisDaCliente(l, false, hoje)).toEqual([]);
  });
  it("saldo aberto há 15 dias ou mais", () => {
    const l = [loc("2026-10-01", 20000), loc("2026-11-01", 20000, null, 800), loc("2026-11-25", 20000)];
    const s = sinaisDaCliente(l, true, hoje);
    expect(s.map((x) => x.tipo)).toEqual(["pagamento_lento"]);
    expect(s[0].titulo).toBe("Pagamento atrasado");
  });
  it("pagando mais devagar", () => {
    const l = [loc("2026-09-01", 20000, "2026-09-02"), loc("2026-10-01", 20000, "2026-10-01"), loc("2026-11-01", 20000, "2026-11-15")];
    expect(sinaisDaCliente(l, true, hoje).map((x) => x.tipo)).toEqual(["pagamento_lento"]);
  });
  it("sumida há mais de 1 ano e quem tem 1 locação ficam de fora", () => {
    expect(sinaisDaCliente([loc("2024-01-01", 50000), loc("2024-02-01", 50000), loc("2024-03-01", 1000)], false, hoje)).toEqual([]);
    expect(sinaisDaCliente([loc("2026-01-01", 50000)], false, hoje)).toEqual([]);
  });
  it("ignora locação futura e sem disparos", () => {
    const l = [loc("2026-09-01", 20000), loc("2026-10-01", 0), loc("2026-11-01", 21000), loc("2026-11-20", 19000), loc("2026-12-20", 1)];
    expect(sinaisDaCliente(l, true, hoje)).toEqual([]);
  });
});

describe("lista e textos", () => {
  it("ordena por gravidade e sugere", () => {
    const l: LocacaoSaude[] = [
      { client_id: "b", event_date: "2026-09-01", shots: 10000, pago_em: "2026-09-01" },
      { client_id: "b", event_date: "2026-10-01", shots: 20000, pago_em: "2026-10-01" },
      { client_id: "b", event_date: "2026-11-01", shots: 22000, pago_em: "2026-11-01" },
      { client_id: "a", event_date: "2026-07-01", shots: 50000, pago_em: "2026-07-01" },
      { client_id: "a", event_date: "2026-07-20", shots: 10000, pago_em: "2026-07-20" },
      { client_id: "a", event_date: "2026-08-10", shots: 10000, pago_em: "2026-08-10" },
    ];
    const s = saudeDasClientes(l, new Set(["b"]), hoje);
    expect(s.map((x) => x.client_id)).toEqual(["a", "b"]);
    expect(s[0].gravidade).toBe(4);
    expect(s[0].sugestao).toContain("esfriando");
    expect(sugestaoDaSaude(s[1].sinais)).toContain("crescendo");
    expect(mensagemSaude("Olá, Dra. Ana!", s[1])).toContain("parabéns");
    expect(mensagemSaude("Olá, Dra. Ana!", s[0])).toMatch(/^Olá, Dra\. Ana! Tudo bem/);
  });
});
