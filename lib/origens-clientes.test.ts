import { describe, expect, it } from "vitest";
import { inicioDaJanela, lerJanela, resumirOrigens } from "./origens-clientes";

const clientes = [
  { id: "a", origem: "instagram", criadoEm: "2026-11-01T10:00:00Z" },
  { id: "b", origem: "instagram", criadoEm: "2026-11-02T10:00:00Z" },
  { id: "c", origem: "instagram", criadoEm: "2025-01-02T10:00:00Z" },
  { id: "d", origem: "indicacao", criadoEm: "2026-10-01T10:00:00Z" },
  { id: "e", origem: null, criadoEm: "2026-10-01T10:00:00Z" },
  { id: "f", origem: "google", criadoEm: "2026-12-01T10:00:00Z" },
];
const locacoes = [
  { clientId: "a", valor: 1000 },
  { clientId: "a", valor: 500 },
  { clientId: "d", valor: 3000 },
  { clientId: "e", valor: 9000 },
  { clientId: null, valor: 50 },
];

describe("resumirOrigens", () => {
  it("conta contatos, quem alugou, conversão e faturamento por origem", () => {
    const r = resumirOrigens(clientes, locacoes);
    const insta = r.linhas.find((l) => l.origem === "instagram")!;
    expect(insta).toMatchObject({ contatos: 3, alugaram: 1, locacoes: 2, faturado: 1500, ticket: 1500 });
    expect(insta.conversao).toBeCloseTo(1 / 3);
    expect(r.totalContatos).toBe(6);
    expect(r.totalAlugaram).toBe(3);
    expect(r.totalFaturado).toBe(13500);
  });
  it("sem origem fica no fim e não vence nenhum destaque", () => {
    const r = resumirOrigens(clientes, locacoes);
    expect(r.linhas[r.linhas.length - 1].origem).toBe("");
    expect(r.linhas[0].origem).toBe("indicacao");
    expect(r.maisFatura?.origem).toBe("indicacao");
    expect(r.melhorConversao?.origem).toBe("instagram"); // única com 3 ou mais contatos
  });
  it("a janela filtra pela data de cadastro", () => {
    const r = resumirOrigens(clientes, locacoes, "2026-11-01");
    expect(r.linhas.map((l) => l.origem).sort()).toEqual(["google", "instagram"]);
    expect(r.linhas.find((l) => l.origem === "instagram")!.contatos).toBe(2);
  });
});

describe("janelas", () => {
  it("calcula o começo de cada uma", () => {
    expect(inicioDaJanela("tudo", "2026-12-15")).toBeNull();
    expect(inicioDaJanela("ano", "2026-12-15")).toBe("2026-01-01");
    expect(inicioDaJanela("12m", "2026-12-15")).toBe("2025-12-15");
    expect(inicioDaJanela("90d", "2026-12-15")).toBe("2026-09-16");
    expect(lerJanela("x")).toBe("tudo");
    expect(lerJanela("90d")).toBe("90d");
  });
});
