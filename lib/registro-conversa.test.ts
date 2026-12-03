import { describe, expect, it } from "vitest";
import {
  diasSugeridos,
  faltaSqlConversa,
  horaDePerguntar,
  lerPendente,
  linhaDoRegistro,
  resumoTravas,
  MINIMO_FORA_MS,
  VALIDADE_PENDENTE_MS,
} from "./registro-conversa";

describe("resumoTravas", () => {
  it("conta objeções, etapas de quem não fechou e resultados", () => {
    const r = resumoTravas([
      { resultado: "vai_pensar", objecoes: ["preco", "decide_com_outro"], etapa: "precos" },
      { resultado: "agora_nao", objecoes: ["preco"], etapa: "precos" },
      { resultado: "agendou", objecoes: [], etapa: "escolha_data" },
      { resultado: "sem_resposta", objecoes: null, etapa: null },
    ]);
    expect(r.conversas).toBe(4);
    expect(r.comTrava).toBe(2);
    expect(r.agendaram).toBe(1);
    expect(r.objecoes[0]).toMatchObject({ id: "preco", rotulo: "Preço", vezes: 2, parte: 1 });
    expect(r.objecoes[1]).toMatchObject({ id: "decide_com_outro", vezes: 1, parte: 0.5 });
    expect(r.etapas).toEqual([{ id: "precos", rotulo: "Preços", vezes: 2, parte: 1 }]);
    expect(r.resultados.map((x) => x.id)).toContain("agendou");
  });

  it("lista vazia não quebra", () => {
    expect(resumoTravas([])).toMatchObject({ conversas: 0, comTrava: 0, objecoes: [], etapas: [] });
  });
});

describe("conversa pendente", () => {
  const agora = 1_800_000_000_000;
  const bruto = (abertaEm: number) => JSON.stringify({ clientId: "c1", nome: "Ana", origem: "relacionamento", abertaEm });

  it("lê e decide a hora de perguntar", () => {
    const p = lerPendente(bruto(agora - 60_000), agora);
    expect(p?.clientId).toBe("c1");
    expect(horaDePerguntar(p, agora)).toBe(true);
    expect(horaDePerguntar(lerPendente(bruto(agora - MINIMO_FORA_MS + 1000), agora), agora)).toBe(false);
  });

  it("vencida, quebrada ou sem cliente não vale", () => {
    expect(lerPendente(bruto(agora - VALIDADE_PENDENTE_MS - 1), agora)).toBeNull();
    expect(lerPendente("{", agora)).toBeNull();
    expect(lerPendente(JSON.stringify({ abertaEm: agora }), agora)).toBeNull();
    expect(lerPendente(null, agora)).toBeNull();
  });
});

describe("apoio", () => {
  it("monta a linha da ficha e sugere o próximo passo", () => {
    expect(linhaDoRegistro({ resultado: "vai_pensar", objecoes: ["preco"], etapa: "precos", proximo_passo: "2026-12-10" })).toBe(
      "Vai pensar · travou em preço · parou em preços · voltar em 10/12"
    );
    expect(diasSugeridos("vai_pensar")).toBe(3);
    expect(diasSugeridos("agendou")).toBeNull();
  });

  it("reconhece a falta do SQL", () => {
    expect(faltaSqlConversa("Could not find the function public.registrar_conversa in the schema cache")).toBe(true);
    expect(faltaSqlConversa('relation "conversas_registro" does not exist')).toBe(true);
    expect(faltaSqlConversa("Sem permissão")).toBe(false);
  });
});
