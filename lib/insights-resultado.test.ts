import { describe, expect, it } from "vitest";
import { clientesMedidas, fraseDoResultado, inicioDaMedicao, resultadoDoInsight, resumoDosResultados, type InsightParaResultado } from "./insights-resultado";

const moeda = (v: number) => `R$ ${v}`;
const base: InsightParaResultado = { status: "feito", resolvido_em: "2026-11-01T13:00:00Z", client_ids: ["a", "b", "c"], contatos: null };

describe("início e clientes medidas", () => {
  it("sem ação não mede", () => {
    expect(inicioDaMedicao({ ...base, status: "novo" })).toBeNull();
    expect(clientesMedidas({ ...base, status: "novo" })).toEqual([]);
  });
  it("com fila mede só quem foi chamada, a partir do primeiro contato", () => {
    const i = { ...base, contatos: { b: "2026-10-30T15:00:00Z", c: "2026-10-31T15:00:00Z" } };
    expect(inicioDaMedicao(i)).toBe("2026-10-30T15:00:00Z");
    expect(clientesMedidas(i)).toEqual(["b", "c"]);
  });
  it("fila conta mesmo com o insight ainda novo", () => {
    const i = { ...base, status: "novo" as const, contatos: { a: "2026-11-02T12:00:00Z" } };
    expect(clientesMedidas(i)).toEqual(["a"]);
  });
});

describe("resultadoDoInsight", () => {
  const eventos = [
    { client_id: "a", created_at: "2026-11-05T12:00:00Z", status: "confirmada", event_type: "hipro_1", rental_id: "r1" },
    { client_id: "a", created_at: "2026-11-20T12:00:00Z", status: "pre_reserva", event_type: "hipro_2", rental_id: null },
    { client_id: "b", created_at: "2026-10-20T12:00:00Z", status: "confirmada", event_type: "hipro_1", rental_id: "r9" }, // antes do Fiz
    { client_id: "c", created_at: "2026-11-10T12:00:00Z", status: "cancelada", event_type: "hipro_1", rental_id: null },
    { client_id: "c", created_at: "2026-12-15T12:00:00Z", status: "confirmada", event_type: "hipro_1", rental_id: "r3" }, // depois dos 30 dias
    { client_id: "x", created_at: "2026-11-05T12:00:00Z", status: "confirmada", event_type: "hipro_1", rental_id: "r4" }, // fora do insight
    { client_id: "b", created_at: "2026-11-06T12:00:00Z", status: "confirmada", event_type: "outros", rental_id: null }, // compromisso
  ];
  const locacoes = [
    { id: "r1", calculated_value: 2000, valor_deslocamento: 150, deslocamento_incluso_no_valor: false },
    { id: "r9", calculated_value: 5000 },
  ];
  it("conta só atendimento novo, não cancelado, dentro da janela", () => {
    const r = resultadoDoInsight(base, eventos, locacoes, "2026-11-12")!;
    expect(r.agendaram).toEqual(["a"]);
    expect(r.atendimentos).toBe(2);
    expect(r.reservas).toBe(1);
    expect(r.faturado).toBe(2150);
    expect(r.concluido).toBe(false);
    expect(r.diasPassados).toBe(11);
    expect(r.fim).toBe("2026-12-01");
  });
  it("conclui depois de 30 dias e monta a frase", () => {
    const r = resultadoDoInsight(base, eventos, locacoes, "2026-12-10")!;
    expect(r.concluido).toBe(true);
    expect(fraseDoResultado(r, moeda)).toBe("Em 30 dias: 1 das 3 clientes deste insight marcou, rendendo R$ 2150 (1 reserva ainda por acontecer).");
  });
  it("frase sem ninguém", () => {
    const r = resultadoDoInsight({ ...base, client_ids: ["c"] }, eventos, locacoes, "2026-11-12")!;
    expect(fraseDoResultado(r, moeda)).toBe("Até agora (dia 11 de 30): ninguém marcou ainda.");
    const fim = resultadoDoInsight({ ...base, client_ids: ["c"] }, eventos, locacoes, "2026-12-30")!;
    expect(fraseDoResultado(fim, moeda)).toBe("Em 30 dias: a cliente deste insight não marcou atendimento.");
  });
  it("resumo soma tudo", () => {
    const r = resultadoDoInsight(base, eventos, locacoes, "2026-11-12");
    expect(resumoDosResultados([r, null])).toEqual({ insights: 1, pessoas: 3, agendaram: 1, faturado: 2150 });
  });
});
