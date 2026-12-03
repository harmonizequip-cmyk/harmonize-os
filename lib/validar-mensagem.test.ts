import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contarEmojis, numerosDoTexto, problemasGraves, avisos, separarAbordagem, validarMensagem } from "./validar-mensagem";

const ids = (c: ReturnType<typeof validarMensagem>) => problemasGraves(c).map((x) => x.id);
const boa =
  "{saudacao} Vou estar em Mossoró na quinta, dia 12, e o HIPRO fica livre na sexta. Como já estarei pertinho, consigo levar até você. Quer que eu separe a sexta?";

describe("validarMensagem", () => {
  it("aprova a mensagem que segue o guia", () => {
    const c = validarMensagem(boa, { variaveis: ["saudacao", "nome"] });
    expect(problemasGraves(c)).toEqual([]);
    expect(avisos(c)).toEqual([]);
  });

  it("recusa travessão, emoji demais e tamanho", () => {
    expect(ids(validarMensagem("Oi — tudo bem?", { variaveis: [] }))).toContain("travessao");
    expect(ids(validarMensagem("Oi 😀😀😀 tudo bem?", { variaveis: [] }))).toContain("emojis");
    expect(ids(validarMensagem("a".repeat(601) + "?", { variaveis: [] }))).toContain("tamanho");
    expect(ids(validarMensagem("a".repeat(700) + "?", { variaveis: [], limite: 800 }))).not.toContain("tamanho");
  });

  it("recusa as expressões da Parte 3 sem pegar pedaço de palavra", () => {
    expect(ids(validarMensagem("Oportunidade única, corra!", { variaveis: [] }))).toContain("proibidas");
    expect(ids(validarMensagem("Você sumiu! Tudo bem?", { variaveis: [] }))).toContain("proibidas");
    expect(ids(validarMensagem("Caso ocorra algum imprevisto, me avise?", { variaveis: [] }))).not.toContain("proibidas");
  });

  it("recusa falar de sistema, IA ou que percebeu a queda", () => {
    expect(ids(validarMensagem("Vi no sistema que você alugou menos. Tudo bem?", { variaveis: [] }))).toContain("bastidores");
    expect(ids(validarMensagem("Percebi que nossa frequência mudou. Tudo bem?", { variaveis: [] }))).toContain("bastidores");
    expect(ids(validarMensagem("Essa IA escreveu. Tudo bem?", { variaveis: [] }))).toContain("bastidores");
    expect(ids(validarMensagem("Vamos ver a ideia? Tudo bem?", { variaveis: [] }))).not.toContain("bastidores");
  });

  it("confere variáveis do modelo e campos sobrando no texto final", () => {
    expect(ids(validarMensagem("{saudacao} Tudo bem, {xyz}?", { variaveis: ["saudacao"] }))).toContain("variaveis");
    expect(ids(validarMensagem("{saudacao Tudo bem?", { variaveis: ["saudacao"] }))).toContain("variaveis");
    expect(ids(validarMensagem("Bom dia! Seu desconto de [10% ou 15%] vence. Quer usar?", { variaveis: null }))).toContain("variaveis");
    expect(ids(validarMensagem("Bom dia, {nome}! Quer usar?", { variaveis: null }))).toContain("variaveis");
    expect(ids(validarMensagem("Bom dia, Dra. Ana! Quer usar?", { variaveis: null }))).not.toContain("variaveis");
  });

  it("na reescrita, número que não estava no original é erro", () => {
    const original = "Tenho o dia 12/03 livre, o valor é R$ 1.200,00. Quer?";
    expect(ids(validarMensagem("Separei o dia 12/03, por R$ 1.200. Quer?", { variaveis: [], original }))).not.toContain("fatos");
    expect(ids(validarMensagem("Restam só 3 datas, dia 12/03. Quer?", { variaveis: [], original }))).toContain("fatos");
  });

  it("avisa sem bloquear: pergunta, maiúsculas e exclamação", () => {
    const c = validarMensagem("ATENÇÃO, o HIPRO chegou!!", { variaveis: [] });
    expect(problemasGraves(c)).toEqual([]);
    expect(avisos(c).map((x) => x.id).sort()).toEqual(["exclamacao", "maiusculas", "pergunta"]);
  });
});

describe("apoio", () => {
  it("conta emojis e números", () => {
    expect(contarEmojis("ok 😀 ✨ fim")).toBe(2);
    expect(numerosDoTexto("{saudacao} dia 05/03, 10%")).toEqual(["5/3", "10"]);
  });

  it("separa a abordagem da mensagem", () => {
    expect(separarAbordagem("ABORDAGEM: D, oportunidade contextual\n\n{saudacao} Oi?")).toEqual({
      abordagem: "D, oportunidade contextual",
      mensagem: "{saudacao} Oi?",
    });
    expect(separarAbordagem("{saudacao} Oi?")).toEqual({ abordagem: null, mensagem: "{saudacao} Oi?" });
  });

  it("a cópia da Edge Function é igual a esta", () => {
    const raiz = process.cwd();
    const a = readFileSync(join(raiz, "lib/validar-mensagem.ts"), "utf8");
    const b = readFileSync(join(raiz, "supabase/functions/assistente/validar-mensagem.ts"), "utf8");
    expect(b).toBe(a);
  });
});
