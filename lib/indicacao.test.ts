import { describe, expect, it } from "vitest";
import { candidatosIndicacao, descontoParaUsar, mensagemLinkIndicacao, situacaoDesconto, tempoRestante } from "./indicacao";

describe("descontos", () => {
  const d = (valido_ate: string, usado_em: string | null = null) => ({ valido_ate, usado_em });
  it("situação", () => {
    expect(situacaoDesconto(d("2026-12-01"), "2026-11-02")).toBe("disponivel");
    expect(situacaoDesconto(d("2026-11-01"), "2026-11-02")).toBe("vencido");
    expect(situacaoDesconto(d("2026-12-01", "x"), "2026-11-02")).toBe("usado");
  });
  it("usa o que vence primeiro e ignora usado e vencido", () => {
    const lista = [d("2027-01-10"), d("2026-12-01", "x"), d("2026-11-20"), d("2026-10-01")];
    expect(descontoParaUsar(lista, "2026-11-02")?.valido_ate).toBe("2026-11-20");
    expect(descontoParaUsar([], "2026-11-02")).toBeNull();
  });
});

describe("candidatosIndicacao", () => {
  const cs = [
    { id: "1", name: "MARIA ANGELA SOUZA" },
    { id: "2", name: "MARIA ANGELA" },
    { id: "3", name: "ANA MARIA", display_name: "Ângela" },
    { id: "4", name: "JOSE" },
  ];
  it("acha por todas as palavras, sem acento, exato primeiro", () => {
    expect(candidatosIndicacao("Maria Ângela", cs).map((c) => c.id)).toEqual(["2", "1"]);
    expect(candidatosIndicacao("angela", cs).map((c) => c.id)).toEqual(["3", "2", "1"]);
    expect(candidatosIndicacao("Fulana", cs)).toEqual([]);
    expect(candidatosIndicacao("Maria Ângela", cs, "2").map((c) => c.id)).toEqual(["1"]);
  });
});

describe("tempoRestante", () => {
  it("conta dias, horas, minutos e acaba", () => {
    const agora = Date.parse("2026-11-02T10:00:00Z");
    expect(tempoRestante("2026-11-09T10:00:00Z", agora)).toMatchObject({ dias: 7, horas: 0, acabou: false });
    expect(tempoRestante("2026-11-02T11:30:15Z", agora)).toMatchObject({ dias: 0, horas: 1, minutos: 30, segundos: 15 });
    expect(tempoRestante("2026-11-01T10:00:00Z", agora).acabou).toBe(true);
  });
});

describe("mensagemLinkIndicacao", () => {
  it("leva o link e os 10%", () => {
    const m = mensagemLinkIndicacao("Olá, Dra. Ana!", "https://x/indicacao/abc");
    expect(m).toContain("https://x/indicacao/abc");
    expect(m).toContain("10%");
  });
});

import { descontosVencendo, diasParaVencer, indicadasSemContato, mensagemBoasVindasIndicacao, mensagemDescontoVencendo, textoVencimento } from "./indicacao";

describe("avisos com urgência", () => {
  const d = (id: string, valido_ate: string, usado_em: string | null = null) => ({ id, valido_ate, usado_em });
  it("conta os dias até vencer", () => {
    expect(diasParaVencer("2026-11-06", "2026-11-06")).toBe(0);
    expect(diasParaVencer("2026-12-01", "2026-11-30")).toBe(1);
  });
  it("lista só os disponíveis que vencem em até 3 dias, o mais urgente primeiro", () => {
    const r = descontosVencendo([d("a", "2026-11-09"), d("b", "2026-11-07"), d("c", "2026-11-10"), d("e", "2026-11-05"), d("f", "2026-11-06", "2026-11-01")], "2026-11-06");
    expect(r.map((x) => [x.id, x.dias])).toEqual([["b", 1], ["a", 3]]);
  });
  it("texto do prazo", () => {
    expect(textoVencimento(0, "2026-11-06")).toBe("vence hoje");
    expect(textoVencimento(1, "2026-11-07")).toBe("vence amanhã (07/11)");
    expect(textoVencimento(3, "2026-11-09")).toBe("vence em 3 dias (09/11)");
  });
  it("mensagens sem travessão e com o prazo", () => {
    const m1 = mensagemDescontoVencendo({ saudacao: "Olá, Dra. Ana!", tipo: "indicado", dias: 1, validoAte: "2026-11-07", outroNome: "Bia" });
    const m2 = mensagemDescontoVencendo({ saudacao: "Olá!", tipo: "indicou", dias: 0, validoAte: "2026-11-06" });
    const m3 = mensagemBoasVindasIndicacao({ saudacao: "Olá!", indicadora: "Bia", validoAte: "2026-12-01" });
    expect(m1).toContain("vence amanhã (07/11)");
    expect(m1).toContain("por indicação de Bia");
    expect(m2).toContain("Hoje é o último dia");
    expect(m3).toContain("válido até 01/12");
    for (const m of [m1, m2, m3]) expect(m).not.toMatch(/—/);
  });
  it("indicadas novas sem contato", () => {
    const l = [
      { id: "a", created_at: "2026-11-05T10:00:00Z" },
      { id: "b", created_at: "2026-10-01T10:00:00Z" },
      { id: "c", created_at: "2026-11-04T10:00:00Z", is_client: true },
      { id: "d", created_at: "2026-11-03T10:00:00Z" },
    ];
    expect(indicadasSemContato(l, new Set(["d"]), "2026-11-06").map((x) => x.id)).toEqual(["a"]);
  });
});

import { nivelIndicacoes, percentualDaIndicacao } from "./indicacao";
describe("nível de indicação", () => {
  it("10% até a 4ª indicada que alugou, 15% da 5ª em diante", () => {
    expect(nivelIndicacoes(0)).toEqual({ percentualProxima: 10, proximoPercentual: 15, faltam: 4, noNivel: false, maximo: false });
    expect(nivelIndicacoes(3)).toMatchObject({ percentualProxima: 10, faltam: 1 });
    expect(nivelIndicacoes(4)).toEqual({ percentualProxima: 15, proximoPercentual: 20, faltam: 5, noNivel: true, maximo: false });
    expect(nivelIndicacoes(8)).toMatchObject({ percentualProxima: 15, faltam: 1 });
    expect(nivelIndicacoes(9)).toEqual({ percentualProxima: 20, proximoPercentual: null, faltam: 0, noNivel: true, maximo: true });
    expect([1, 4, 5, 9, 10, 30].map(percentualDaIndicacao)).toEqual([10, 10, 15, 15, 20, 20]);
  });
  it("mensagem de vencimento usa o percentual do desconto", () => {
    expect(mensagemDescontoVencendo({ saudacao: "Olá!", tipo: "indicou", dias: 2, validoAte: "2026-12-05", percentual: 15 })).toContain("15% de desconto");
  });
});
import { mensagemConviteColega } from "./indicacao";
describe("convite para a colega", () => {
  it("leva o link e os 10%", () => {
    const m = mensagemConviteColega("https://x/indicacao/abc");
    expect(m).toContain("10% de desconto");
    expect(m).toContain("https://x/indicacao/abc");
    expect(m).not.toContain("—");
  });
});

import { progressoIndicacoes } from "./indicacao";
describe("termômetro das indicações", () => {
  it("anda de 0 a 9 com marcos em 15% e 20%", () => {
    expect(progressoIndicacoes(0)).toMatchObject({ fracao: 0, faltam: 4, titulo: "Comece agora", dica: null });
    expect(progressoIndicacoes(1).titulo).toBe("Bom começo!");
    expect(progressoIndicacoes(2).titulo).toBe("Você já está na metade!");
    expect(progressoIndicacoes(3)).toMatchObject({ faltam: 1, titulo: "Falta só 1 para os 15%!" });
    expect(progressoIndicacoes(4)).toMatchObject({ titulo: "Você está no nível 15%", texto: "Faltam 5 indicações para cada uma valer 20%." });
    expect(progressoIndicacoes(4).marcos).toEqual([
      { posicao: 4, percentual: 15, atingido: true },
      { posicao: 9, percentual: 20, atingido: false },
    ]);
    expect(progressoIndicacoes(8).titulo).toBe("Falta só 1 para os 20%!");
    expect(progressoIndicacoes(9)).toMatchObject({ fracao: 1, completo: true, titulo: "Nível máximo: 20%!" });
    expect(progressoIndicacoes(15).fracao).toBe(1);
  });
  it("mostra onde chegaria com as que ainda não alugaram", () => {
    expect(progressoIndicacoes(3, 1).dica).toBe("1 colega indicada ainda não alugou. Se ela alugar, você chega aos 15%.");
    expect(progressoIndicacoes(1, 2).dica).toBe("2 colegas indicadas ainda não alugaram. Se elas alugarem, faltará só 1 para os 15%.");
    expect(progressoIndicacoes(6, 3).dica).toBe("3 colegas indicadas ainda não alugaram. Se elas alugarem, você chega aos 20%.");
    expect(progressoIndicacoes(0, 1).dica).toBe("1 colega indicada ainda não alugou. Se ela alugar, faltarão só 3 para os 15%.");
    expect(progressoIndicacoes(9, 3).dica).toBeNull();
    for (let n = 0; n < 12; n++) expect(progressoIndicacoes(n, 2).texto + (progressoIndicacoes(n, 2).dica ?? "")).not.toContain("—");
  });
});
describe("mensagem do programa", () => {
  it("com e sem link", () => {
    expect(mensagemLinkIndicacao("Olá!", "https://x/i/1")).toContain("https://x/i/1");
    const sem = mensagemLinkIndicacao("Olá!", null);
    expect(sem).toContain("20%");
    expect(sem).toContain("Quer que eu te mande o seu link");
    expect(sem.length).toBeLessThan(260);
    expect(sem).not.toContain("—");
  });
});
import { lerDiasProrrogar } from "./indicacao";
describe("prorrogar voucher", () => {
  it("aceita de 1 a 365 dias", () => {
    expect(lerDiasProrrogar("30")).toBe(30);
    expect(lerDiasProrrogar(" 45 dias")).toBe(45);
    expect(lerDiasProrrogar("0")).toBeNull();
    expect(lerDiasProrrogar("400")).toBeNull();
    expect(lerDiasProrrogar("")).toBeNull();
    expect(lerDiasProrrogar(null)).toBeNull();
  });
});

describe("mensagens para a cliente encaminhar", () => {
  it("a da cliente avisa que o link vem abaixo e não leva o link", () => {
    const m = mensagemLinkIndicacao("Olá, Dra. Ana!", "https://x/i/1", { encaminharAbaixo: true });
    expect(m).not.toContain("https://x/i/1");
    expect(m).toContain("encaminhar");
  });
  it("a de encaminhar leva o link e não fala como a Harmonize", () => {
    const m = mensagemConviteColega("https://x/i/1");
    expect(m).toContain("https://x/i/1");
    expect(m).toContain("meu link");
    expect(m).not.toContain("—");
  });
});
