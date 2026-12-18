import { describe, expect, it } from "vitest";
import {
  ANOTACAO_NAO_EH_NOVA,
  acompanhamentosDoDia,
  anotacaoAcompanhamento,
  diaDoMarco,
  mensagemAcompanhamento,
} from "./acompanhamento-novas";

const loc = (clientId: string, inicio: string, fim = inicio) => ({ clientId, inicio, fim });

describe("acompanhamentosDoDia", () => {
  it("30 dias depois do fim da primeira locação", () => {
    const r = acompanhamentosDoDia({ locacoes: [loc("a", "2026-11-14")], anotacoes: [], hoje: "2026-12-18" });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ marco: 30, dataMarco: "2026-12-14", atraso: 4 });
  });

  it("conta do último dia da locação de vários dias", () => {
    const r = acompanhamentosDoDia({ locacoes: [loc("a", "2026-11-10", "2026-11-14")], anotacoes: [], hoje: "2026-12-14" });
    expect(r[0]).toMatchObject({ marco: 30, atraso: 0 });
  });

  it("antes de vencer e depois da janela não aparece", () => {
    expect(acompanhamentosDoDia({ locacoes: [loc("a", "2026-11-20")], anotacoes: [], hoje: "2026-12-18" })).toHaveLength(0);
    expect(acompanhamentosDoDia({ locacoes: [loc("a", "2026-10-25")], anotacoes: [], hoje: "2026-12-18" })).toHaveLength(0);
  });

  it("vale a primeira locação, não a seguinte", () => {
    const r = acompanhamentosDoDia({ locacoes: [loc("a", "2026-12-10"), loc("a", "2026-10-19")], anotacoes: [], hoje: "2026-12-18" });
    expect(r[0]).toMatchObject({ marco: 60, primeiraInicio: "2026-10-19" });
  });

  it("marco feito ou pulado some; não é nova some de vez", () => {
    const base = { locacoes: [loc("a", "2026-11-14")], hoje: "2026-12-18" };
    expect(acompanhamentosDoDia({ ...base, anotacoes: [{ clientId: "a", texto: anotacaoAcompanhamento(30, "enviada") }] })).toHaveLength(0);
    expect(acompanhamentosDoDia({ ...base, anotacoes: [{ clientId: "a", texto: anotacaoAcompanhamento(30, "pulada") }] })).toHaveLength(0);
    expect(acompanhamentosDoDia({ ...base, anotacoes: [{ clientId: "a", texto: ANOTACAO_NAO_EH_NOVA }] })).toHaveLength(0);
    expect(acompanhamentosDoDia({ ...base, anotacoes: [{ clientId: "a", texto: anotacaoAcompanhamento(60, "enviada") }] })).toHaveLength(1);
  });

  it("primeira locação antes do início do acompanhamento e cliente fora não entram", () => {
    expect(acompanhamentosDoDia({ locacoes: [loc("a", "2026-09-17")], anotacoes: [], hoje: "2026-12-18" })).toHaveLength(0);
    expect(acompanhamentosDoDia({ locacoes: [loc("a", "2026-11-14")], anotacoes: [], hoje: "2026-12-18", fora: new Set(["a"]) })).toHaveLength(0);
  });

  it("90 dias", () => {
    const r = acompanhamentosDoDia({ locacoes: [loc("a", "2026-10-01")], anotacoes: [], hoje: "2026-12-30", inicio: "2026-10-01" });
    expect(r[0]).toMatchObject({ marco: 90, dataMarco: "2026-12-30" });
  });
});

describe("mensagem", () => {
  it("dia no mesmo mês e em outro mês", () => {
    expect(diaDoMarco("2026-12-14", "2026-12-18")).toBe("14");
    expect(diaDoMarco("2026-11-28", "2026-12-03")).toBe("28/11");
  });

  it("texto do dono no de 30 dias", () => {
    const agora = new Date("2026-12-18T17:00:00Z"); // 14h em Brasília
    const m = mensagemAcompanhamento({
      marco: 30,
      dataMarco: "2026-12-14",
      primeiraInicio: "2026-11-14",
      hoje: "2026-12-18",
      name: "DRA. JUNIA SILVA",
      agora,
    });
    expect(m).toBe(
      "Olá, Dra. Junia, boa tarde! Tudo bem? 😊\n\n" +
        "Queria saber como foram os resultados das pacientes que você atendeu com o HIPRO naquela locação de Novembro, vi que dia 14 já completou os 30 dias.\n\n" +
        "Já conseguiu acompanhar a evolução?\n\n" +
        "Fiquei curioso para saber suas impressões e como foi a experiência no geral! 😃"
    );
  });

  it("Dr. leva dos pacientes", () => {
    const m = mensagemAcompanhamento({ marco: 60, dataMarco: "2026-12-14", primeiraInicio: "2026-10-15", hoje: "2026-12-18", name: "DR. IRINEU" });
    expect(m).toContain("resultados dos pacientes");
    expect(m).toContain("locação de Outubro");
  });
});
