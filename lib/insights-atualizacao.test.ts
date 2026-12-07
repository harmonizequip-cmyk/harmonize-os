import { describe, expect, it } from "vitest";
import { atualizacaoDoInsight, fraseDaAtualizacao, rotuloIdade, substituidosPelaRodada } from "./insights-atualizacao";

const insight = { created_at: "2026-12-03T13:00:00Z", client_ids: ["a", "b", "c", "d"] };
const ev = (client_id: string, created_at: string, extra = {}) => ({ client_id, created_at, date_start: "2026-12-15", status: "pendente", event_type: "hipro_1", is_test: false, ...extra });

describe("atualização do insight", () => {
  it("vê o que aconteceu depois de gerado, com prioridade para marcar", () => {
    const a = atualizacaoDoInsight(
      insight,
      "2026-12-07",
      [ev("a", "2026-12-04T10:00:00Z"), ev("b", "2026-12-01T10:00:00Z"), ev("c", "2026-12-05T10:00:00Z", { status: "cancelada" })],
      [{ client_id: "c", created_at: "2026-12-05T15:00:00Z" }, { client_id: "a", created_at: "2026-12-05T15:00:00Z" }],
      [{ client_id: "d", created_at: "2026-12-06T15:00:00Z", valor: 300 }]
    );
    expect(a.clientes.map((c) => c.mudanca)).toEqual(["marcou", null, "conversou", "pagou"]);
    expect(a.clientes[0].quando).toBe("2026-12-15");
    expect(a.pendentes).toEqual(["b"]);
    expect(a.dias).toBe(4);
    expect(a.desatualizado).toBe(false);
    expect(fraseDaAtualizacao(a)).toBe("Desde então, das 4 clientes: 1 já marcou atendimento, 1 pagou, você já falou com 1.");
  });

  it("idade e frase vazia", () => {
    expect(rotuloIdade("2026-12-03T13:00:00Z", "2026-12-07")).toBe("Gerado em 03/12 · há 4 dias");
    expect(rotuloIdade("2026-12-07T02:00:00Z", "2026-12-06")).toBe("Gerado hoje"); // 23 h de 06/12 em Brasília
    expect(atualizacaoDoInsight(insight, "2026-12-12", [], [], []).desatualizado).toBe(true);
    expect(fraseDaAtualizacao(atualizacaoDoInsight(insight, "2026-12-07", [], [], []))).toBeNull();
  });

  it("rodada nova tira os antigos em que você não mexeu", () => {
    const l = [
      { id: "1", status: "novo", created_at: "2026-12-01T10:00:00Z", contatos: null },
      { id: "2", status: "novo", created_at: "2026-12-01T10:00:00Z", contatos: { a: "x" } },
      { id: "3", status: "feito", created_at: "2026-12-01T10:00:00Z" },
      { id: "4", status: "novo", created_at: "2026-12-07T10:00:00Z" },
    ];
    expect(substituidosPelaRodada(l, "2026-12-07T09:00:00Z")).toEqual(["1"]);
  });
});
