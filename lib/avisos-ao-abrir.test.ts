import { describe, expect, it } from "vitest";
import { avisosParaCartoes, deveAbrirCartoes, lerAdiados } from "./avisos-ao-abrir";

const a = (id: string, nivel: "urgente" | "atencao" | "info") => ({ id, icone: "taxa", texto: id, href: "/x", nivel });

describe("avisos ao abrir", () => {
  it("adiados valem só no dia", () => {
    expect(lerAdiados('{"taxas":"2026-12-03","agua":"2026-12-02"}', "2026-12-03")).toEqual({ taxas: "2026-12-03" });
    expect(lerAdiados("lixo", "2026-12-03")).toEqual({});
    expect(lerAdiados(null, "2026-12-03")).toEqual({});
  });
  it("tira adiados e põe urgente primeiro", () => {
    const r = avisosParaCartoes([a("info1", "info"), a("taxas", "urgente"), a("conf", "atencao"), a("urg", "urgente")], { taxas: "2026-12-03" });
    expect(r.map((x) => x.id)).toEqual(["urg", "conf", "info1"]);
  });
  it("não abre no Pessoal, no Planejador em tela cheia nem por link de ação", () => {
    expect(deveAbrirCartoes("/dashboard", "")).toBe(true);
    expect(deveAbrirCartoes("/agenda", "?aba=compromissos")).toBe(true);
    expect(deveAbrirCartoes("/planejador/acessos", "")).toBe(true);
    expect(deveAbrirCartoes("/pessoal", "")).toBe(false);
    expect(deveAbrirCartoes("/planejador/123", "")).toBe(false);
    expect(deveAbrirCartoes("/agenda", "?confirmar=1")).toBe(false);
    expect(deveAbrirCartoes("/tarefas", "?fila=1")).toBe(false);
    expect(deveAbrirCartoes("/avisos", "")).toBe(false);
  });
});
