import { describe, expect, it } from "vitest";
import {
  diasSugeridos,
  faltaSqlConversa,
  adiarPendente,
  comConversaAberta,
  lerPendentes,
  linhaDoRegistro,
  paraPerguntar,
  quandoFoiAberta,
  resumoTravas,
  semJaRegistradas,
  type ConversaPendente,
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

describe("conversas pendentes (perguntadas no dia seguinte)", () => {
  // 07/12/2026 10:00 em Brasília = 13:00 UTC
  const agora = Date.parse("2026-12-07T13:00:00Z");
  const ontem15 = Date.parse("2026-12-06T18:20:00Z");
  const hoje9 = Date.parse("2026-12-07T12:00:00Z");
  const p = (clientId: string, abertaEm: number, extra = {}) => ({ clientId, nome: clientId, origem: "relacionamento", abertaEm, ...extra });

  it("lê a lista, junta a chave antiga, tira repetida e vencida", () => {
    const l = lerPendentes(
      JSON.stringify([p("a", ontem15), p("a", hoje9), p("velha", Date.parse("2026-11-20T12:00:00Z")), { abertaEm: 1 }]),
      JSON.stringify(p("b", ontem15)),
      agora
    );
    expect(l.map((x) => x.clientId)).toEqual(["b", "a"]);
    expect(l.find((x) => x.clientId === "a")?.abertaEm).toBe(hoje9);
    expect(lerPendentes("{", null, agora)).toEqual([]);
  });

  it("só pergunta as de antes de hoje, depois das 6 h, respeitando o adiamento", () => {
    const l = lerPendentes(JSON.stringify([p("a", ontem15), p("b", hoje9), p("c", ontem15, { adiadaAte: "2026-12-08" })]), null, agora);
    expect(paraPerguntar(l, agora).map((x) => x.clientId)).toEqual(["a"]);
    expect(paraPerguntar(l, Date.parse("2026-12-07T08:00:00Z"))).toEqual([]); // 5 h em Brasília
    const adiada = adiarPendente(l, "a", agora);
    expect(paraPerguntar(adiada, agora)).toEqual([]);
    expect(paraPerguntar(adiada, agora + 86_400_000).map((x) => x.clientId)).toContain("a");
  });

  it("tira quem já registrou depois de abrir e escreve quando foi", () => {
    const l = [p("a", ontem15), p("b", ontem15)] as ConversaPendente[];
    expect(semJaRegistradas(l, [{ client_id: "a", created_at: "2026-12-06T20:00:00Z" }, { client_id: "b", created_at: "2026-12-05T20:00:00Z" }]).map((x) => x.clientId)).toEqual(["b"]);
    expect(quandoFoiAberta(ontem15, agora)).toBe("ontem às 15:20");
    expect(comConversaAberta(l, p("a", hoje9) as ConversaPendente).map((x) => x.clientId)).toEqual(["b", "a"]);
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
