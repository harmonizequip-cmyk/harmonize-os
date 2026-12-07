import { describe, expect, it } from "vitest";
import { anotacaoDoMotivo, deveCobrarHoje, guardarMotivo, itensParaCobrar } from "./cerebro-cobranca";
import type { AtualizacaoInsight } from "./insights-atualizacao";

const at = (dias: number, pendentes: string[]): AtualizacaoInsight => ({ dias, desatualizado: false, clientes: [], marcaram: 0, pagaram: 0, conversaram: 0, pendentes });

describe("o que ficou para trás", () => {
  const insights = [
    { id: "i1", titulo: "Chamar sumidas", status: "novo", impacto: 2, client_ids: ["a", "b", "c"], contatos: { b: "x" } },
    { id: "i2", titulo: "Hoje", status: "novo", impacto: 3, client_ids: ["d"] },
    { id: "i3", titulo: "Feito", status: "feito", impacto: 3, client_ids: ["e"] },
    { id: "i4", titulo: "Alto", status: "novo", impacto: 3, client_ids: ["f"] },
  ];
  const mapa = new Map([["i1", at(3, ["a", "b", "c"])], ["i2", at(0, ["d"])], ["i3", at(5, ["e"])], ["i4", at(1, ["f"])]]);

  it("lista quem ninguém chamou, sem os de hoje e com motivo valendo", () => {
    let m = guardarMotivo({}, "i1", "c", "nao_faz_sentido", "2026-12-08");
    expect(itensParaCobrar(insights, mapa, m, "2026-12-07")).toEqual([
      { insightId: "i4", titulo: "Alto", dias: 1, impacto: 3, clientes: ["f"] },
      { insightId: "i1", titulo: "Chamar sumidas", dias: 3, impacto: 2, clientes: ["a"] },
    ]);
    m = guardarMotivo(m, "i1", "a", "sem_tempo", "2026-12-08");
    expect(itensParaCobrar(insights, mapa, m, "2026-12-07").map((x) => x.insightId)).toEqual(["i4"]);
    expect(itensParaCobrar(insights, mapa, m, "2026-12-08").find((x) => x.insightId === "i1")?.clientes).toEqual(["a"]);
  });

  it("uma vez por dia e anotação legível", () => {
    expect(deveCobrarHoje(null, "2026-12-07", 8)).toBe(true);
    expect(deveCobrarHoje("2026-12-07", "2026-12-07", 8)).toBe(false);
    expect(deveCobrarHoje(null, "2026-12-07", 5)).toBe(false);
    expect(anotacaoDoMotivo("Chamar sumidas", "outro", "viajando")).toBe('Cérebro: não chamei para "Chamar sumidas". Motivo: outro motivo (viajando).');
  });
});
