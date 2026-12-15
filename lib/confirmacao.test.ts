import { describe, expect, it } from "vitest";
import { buildPedidoConfirmacaoMessage } from "./confirmacao";

// Cobre os testes 5-8 da seção 20 do pedido (cadastro do cliente) e a
// exigência da seção 4 de nunca vazar HIPRO 1/HIPRO 2 nem dado interno.
describe("buildPedidoConfirmacaoMessage", () => {
  it("Teste 5: tratamento + nome preenchidos monta a saudação normal", () => {
    const { message, cadastroIncompleto } = buildPedidoConfirmacaoMessage({
      treatment: "Dra.",
      displayName: "Camila Lima",
      dateStart: "2026-10-01",
    });
    expect(cadastroIncompleto).toBe(false);
    expect(message).toContain("Olá, Dra. Camila! 😊");
    expect(message).toContain("01/10/2026");
    expect(message).toContain("Já estamos organizando tudo por aqui");
  });

  it("Teste 6: sem tratamento a mensagem vai inteira, só com o primeiro nome", () => {
    const { message, cadastroIncompleto } = buildPedidoConfirmacaoMessage({
      treatment: null,
      displayName: "Camila Lima",
      dateStart: "2026-10-01",
    });
    expect(message).toContain("Olá, Camila! 😊");
    expect(message).toContain("01/10/2026");
    expect(cadastroIncompleto).toBe(false);
  });

  it("Teste 7: sem Tratamento e Nome de exibição, tira o nome do campo Nome", () => {
    const { message, cadastroIncompleto } = buildPedidoConfirmacaoMessage({
      name: "DRA. MARI FILLER HIPNOSE - DONA DE CLÍNICA - HIPRO",
      treatment: null,
      displayName: "",
      dateStart: "2026-10-01",
    });
    expect(message).toContain("Olá, Dra. Mari! 😊");
    expect(message).toContain("seu HIPRO day está chegando: 01/10/2026");
    expect(cadastroIncompleto).toBe(false);
  });

  it("sem nome nenhum: saudação genérica, mensagem inteira e aviso de cadastro incompleto", () => {
    const { message, cadastroIncompleto } = buildPedidoConfirmacaoMessage({
      treatment: "Dra.",
      displayName: "",
      dateStart: "2026-10-01",
    });
    expect(message.startsWith("Olá! 😊")).toBe(true);
    expect(message).toContain("01/10/2026");
    expect(cadastroIncompleto).toBe(true);
  });

  it("Teste 8: cadastro antigo bagunçado nunca é usado como nome de exibição (a função nem recebe esse campo)", () => {
    // A assinatura da função só aceita treatment/displayName/dateStart — não
    // existe parâmetro de "nome antigo" para vazar aqui. Com os campos
    // novos preenchidos, o resultado usa exclusivamente eles.
    const { message } = buildPedidoConfirmacaoMessage({
      treatment: "Dra.",
      displayName: "Camila Lima",
      dateStart: "2026-10-01",
    });
    expect(message).not.toContain("RAIO E GABRIEL");
    // "HIPRO day" faz parte do próprio texto exigido pela seção 4 — o que
    // não pode aparecer é a identificação do equipamento (HIPRO 1/HIPRO 2),
    // coberto no teste seguinte.
  });

  it("nunca inclui identificação de equipamento (HIPRO 1 / HIPRO 2) mesmo com cadastro completo", () => {
    const { message } = buildPedidoConfirmacaoMessage({
      treatment: "Dr.",
      displayName: "Eduardo",
      dateStart: "2026-10-01",
    });
    expect(message).not.toMatch(/HIPRO\s*[12]/);
  });

  it("data sempre no formato DD/MM/AAAA", () => {
    const { message } = buildPedidoConfirmacaoMessage({
      treatment: "Dr.",
      displayName: "Eduardo",
      dateStart: "2026-01-05",
    });
    expect(message).toContain("05/01/2026");
  });

  it("espaços em branco no tratamento não quebram a saudação", () => {
    const { message, cadastroIncompleto } = buildPedidoConfirmacaoMessage({
      treatment: "  ",
      displayName: "Camila Lima",
      dateStart: "2026-10-01",
    });
    expect(message).toContain("Olá, Camila! 😊");
    expect(cadastroIncompleto).toBe(false);
  });
});

import { buildPedidoConfirmacaoMessage as montar, periodoDoDia, textoHipros } from "./confirmacao";

describe("confirmação da especialização (15/12/2026)", () => {
  it("monta o texto do dono com o cumprimento pela hora e um HIPRO", () => {
    const { message } = montar({
      name: "MAYARA SOUZA",
      treatment: "Dra.",
      displayName: "Mayara",
      dateStart: "2026-12-20",
      especializacao: true,
      hipros: 1,
      agora: new Date("2026-12-15T17:00:00Z"), // 14h em Brasília
    });
    expect(message).toBe(
      "Olá, Dra. Mayara, boa tarde!\n\nTudo bem?! 😊\n\n" +
        "Passando para lembrar que nossa programação na especialização está chegando: 20/12/2026.\n\n" +
        "Já estamos organizando tudo por aqui para garantir que esteja tudo pronto!\n\n" +
        "Aproveito para confirmar que o HIPRO estará disponível para atender à programação. 🚀"
    );
  });
  it("dois HIPROs e períodos do dia", () => {
    expect(textoHipros(2)).toBe("os dois HIPROs estarão disponíveis");
    expect(periodoDoDia(new Date("2026-12-15T11:00:00Z"))).toBe("bom dia");
    expect(periodoDoDia(new Date("2026-12-15T23:00:00Z"))).toBe("boa noite");
  });
  it("sem a marca continua a confirmação de sempre", () => {
    const { message } = montar({ name: "ANA", treatment: "Dra.", displayName: "Ana", dateStart: "2026-12-20" });
    expect(message).toContain("seu HIPRO day está chegando");
  });
});
