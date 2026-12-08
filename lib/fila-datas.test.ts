import { describe, expect, it } from "vitest";
import { prazosParaAvisar, textoHoras, mensagemLembretePrazo } from "./fila-datas";
import { anotacaoPrazoCombinado } from "./fila-datas";
import { anotacaoManterNaFila, anotacaoOferta, anotacaoProrrogacao, aplicarPrazos, ofertasDasAnotacoes, contaComoPedido, datasNaFilaDaCliente, filaCompleta, filaPorData, mensagemDataNaFila } from "./fila-datas";

const a = (client_id: string, texto: string, created_at: string, origem = "digitada") => ({ client_id, texto, created_at, origem });

describe("filaPorData", () => {
  it("quem pediu primeiro vem primeiro", () => {
    const f = filaPorData(
      [
        a("outra", "Pediu pelo portal as datas: 10/12/2026. Interesse em alugar.", "2026-12-03T15:00:00Z", "portal"),
        a("renata", "Mostrou interesse em alugar dia 10 de dezembro", "2026-12-01T12:00:00Z"),
      ],
      "2026-12-06"
    );
    expect(f.get("2026-12-10")!.map((p) => p.clientId)).toEqual(["renata", "outra"]);
  });
  it("pedir de novo não muda a posição; desistir tira", () => {
    const f = filaPorData(
      [
        a("renata", "Datas de interesse (pelo formulário): 10/12/2026, 12/12/2026.", "2026-12-01T12:00:00Z", "formulario"),
        a("bia", "Interesse no dia 10/12", "2026-12-02T12:00:00Z"),
        a("renata", "Ainda com interesse no 10/12", "2026-12-04T12:00:00Z"),
        a("renata", "Desistiu pelo portal do pedido das datas: 12/12/2026.", "2026-12-05T12:00:00Z", "portal"),
      ],
      "2026-12-06"
    );
    expect(f.get("2026-12-10")!.map((p) => p.clientId)).toEqual(["renata", "bia"]);
    expect(f.has("2026-12-12")).toBe(false);
  });
  it("ignora data passada e anotação sem interesse", () => {
    const f = filaPorData([a("x", "Pagou dia 10/12", "2026-12-01T12:00:00Z"), a("y", "Interesse dia 05/12", "2026-12-01T12:00:00Z")], "2026-12-06");
    expect(f.size).toBe(0);
    expect(contaComoPedido({ texto: "dia 10/12", origem: "campanha" })).toBe(false);
  });
  it("reserva marcada tira das outras datas; pedido depois volta", () => {
    const anot = [
      a("renata", "Pediu pelo portal as datas: 10/12/2026, 12/12/2026, 15/12/2026.", "2026-12-01T12:00:00Z", "portal"),
      a("bia", "Interesse dia 12/12", "2026-12-02T12:00:00Z"),
    ];
    const f = filaPorData(anot, "2026-12-06", [{ client_id: "renata", created_at: "2026-12-03T12:00:00Z" }]);
    expect(f.has("2026-12-10")).toBe(false);
    expect(f.get("2026-12-12")!.map((p) => p.clientId)).toEqual(["bia"]);
    const g = filaPorData([...anot, a("renata", "Interesse também no 12/12", "2026-12-04T12:00:00Z")], "2026-12-06", [
      { client_id: "renata", created_at: "2026-12-03T12:00:00Z" },
    ]);
    expect(g.get("2026-12-12")!.map((p) => p.clientId)).toEqual(["bia", "renata"]);
  });
  it("manter na fila devolve a posição de antes", () => {
    const anot = [
      a("renata", "Pediu pelo portal as datas: 10/12/2026, 12/12/2026.", "2026-12-01T12:00:00Z", "portal"),
      a("bia", "Interesse dia 12/12", "2026-12-02T12:00:00Z"),
    ];
    const res = [{ client_id: "renata", created_at: "2026-12-03T12:00:00Z", date_start: "2026-12-10", date_end: "2026-12-10" }];
    const sem = filaCompleta(anot, "2026-12-06", res);
    expect(sem.sairamPorReserva.get("2026-12-12")!.map((p) => p.clientId)).toEqual(["renata"]);
    expect(sem.sairamPorReserva.has("2026-12-10")).toBe(false);
    const com = filaCompleta([...anot, a("renata", anotacaoManterNaFila(["2026-12-12"]), "2026-12-04T12:00:00Z")], "2026-12-06", res);
    expect(com.filas.get("2026-12-12")!.map((p) => p.clientId)).toEqual(["renata", "bia"]);
    expect(com.sairamPorReserva.size).toBe(0);
    expect(anotacaoManterNaFila(["2026-12-12"])).toBe("Manter na fila de espera: 12/12/2026.");
  });
  it("datas da cliente antes da reserva nova", () => {
    const anot = [a("renata", "Pediu pelo portal as datas: 10/12/2026, 12/12/2026.", "2026-12-01T12:00:00Z", "portal")];
    expect(datasNaFilaDaCliente("renata", anot, "2026-12-06", [], ["2026-12-10"])).toEqual(["2026-12-12"]);
  });
  it("mensagem", () => {
    expect(mensagemDataNaFila("Olá, Renata!", "2026-12-10", "2026-12-06T17:30:00Z")).toBe(
      "Olá, Renata! Você me pediu o dia 10/12 e ele está livre para você. Isso ainda não é uma reserva: para concluir a reserva, é necessário o pagamento da taxa de reserva em até 24 horas (até 07/12 às 14:30). Depois disso, a data passa para a próxima pessoa da fila. Quer que eu já reserve o HIPRO?"
    );
  });
  it("mensagem com o valor da taxa", () => {
    expect(mensagemDataNaFila("Olá, Renata!", "2026-12-10", "2026-12-06T17:30:00Z", 250)).toContain("pagamento da taxa de reserva (R$\u00a0250,00) em até 24 horas");
  });
  it("oferta, prazo de 24 horas e prorrogação", () => {
    const t = anotacaoOferta("2026-12-10", "2026-12-06T17:30:00Z");
    expect(t).toBe("Avisei que o dia 10/12/2026 está livre. Prazo de 24 horas para pagar a taxa e confirmar (até amanhã às 14:30).");
    const of = ofertasDasAnotacoes([a("renata", t, "2026-12-06T17:30:00Z")]);
    expect(of).toEqual([{ client_id: "renata", data: "2026-12-10", em: "2026-12-06T17:30:00Z", tipo: "oferta" }]);
    const fila = [
      { clientId: "renata", pediuEm: "2026-12-01T12:00:00Z", origem: "portal", texto: "" },
      { clientId: "bia", pediuEm: "2026-12-02T12:00:00Z", origem: "portal", texto: "" },
    ];
    const dentro = aplicarPrazos("2026-12-10", fila, of, "2026-12-07T17:00:00Z");
    expect(dentro.map((p) => [p.clientId, p.prazoVencido])).toEqual([["renata", false], ["bia", false]]);
    const vencido = aplicarPrazos("2026-12-10", fila, of, "2026-12-07T18:00:00Z");
    expect(vencido.map((p) => [p.clientId, p.prazoVencido])).toEqual([["bia", false], ["renata", true]]);
    // Prorrogou (mesmo depois de vencido): mais 24 horas sobre o prazo.
    const pr = ofertasDasAnotacoes([a("renata", t, "2026-12-06T17:30:00Z"), a("renata", anotacaoProrrogacao("2026-12-10"), "2026-12-07T19:00:00Z")]);
    const depois = aplicarPrazos("2026-12-10", fila, pr, "2026-12-08T10:00:00Z");
    expect(depois[0]).toMatchObject({ clientId: "renata", prazoVencido: false, prorrogacoes: 1, prazoAte: "2026-12-08T17:30:00.000Z" });
  });
});

describe("prazosParaAvisar", () => {
  const base = { hoje: "2026-12-06", reservas: [] as { client_id: string; created_at: string }[] };
  it("avisa com 6 horas ou menos e depois de vencido", () => {
    const ofertas = [{ client_id: "r", data: "2026-12-10", em: "2026-12-06T10:00:00Z", tipo: "oferta" as const }];
    expect(prazosParaAvisar({ ...base, ofertas, preReservas: [], agora: "2026-12-07T03:00:00Z" })).toHaveLength(0);
    const quase = prazosParaAvisar({ ...base, ofertas, preReservas: [], agora: "2026-12-07T05:00:00Z" });
    expect(quase[0]).toMatchObject({ clientId: "r", vencido: false, origem: "fila" });
    expect(textoHoras(quase[0].horas)).toBe("faltam 5 h");
    const venc = prazosParaAvisar({ ...base, ofertas, preReservas: [], agora: "2026-12-07T12:00:00Z" });
    expect(venc[0].vencido).toBe(true);
    expect(textoHoras(venc[0].horas)).toBe("venceu há 2 h");
  });
  it("some quando ela reservou depois da oferta; pré-reserva usa a hora em que foi marcada", () => {
    const ofertas = [{ client_id: "r", data: "2026-12-10", em: "2026-12-06T10:00:00Z", tipo: "oferta" as const }];
    const res = prazosParaAvisar({
      ...base,
      ofertas,
      reservas: [{ client_id: "r", created_at: "2026-12-06T12:00:00Z" }],
      preReservas: [{ id: "e1", client_id: "r", date_start: "2026-12-10", created_at: "2026-12-06T12:00:00Z" }],
      agora: "2026-12-07T08:00:00Z",
    });
    expect(res).toEqual([expect.objectContaining({ origem: "pre_reserva", eventId: "e1", prazoAte: "2026-12-07T12:00:00.000Z" })]);
  });
  it("prazo combinado substitui o de 24 horas", () => {
    const t = anotacaoPrazoCombinado("2026-12-10", "2026-12-09", "18:00");
    expect(t).toBe("Combinei com ela o prazo do dia 10/12/2026: até 09-12-2026 às 18:00.");
    // O prazo com traço não vira data pedida.
    expect(filaPorData([a("r", `Interesse. ${t}`, "2026-12-06T12:00:00Z")], "2026-12-06").has("2026-12-09")).toBe(false);
    const of = ofertasDasAnotacoes([a("r", anotacaoOferta("2026-12-10", "2026-12-06T13:00:00Z"), "2026-12-06T13:00:00Z"), a("r", t, "2026-12-06T14:00:00Z")]);
    expect(of[1]).toMatchObject({ tipo: "combinado", ate: "2026-12-09T21:00:00.000Z" });
    expect(prazosParaAvisar({ hoje: "2026-12-06", reservas: [], ofertas: of, preReservas: [], agora: "2026-12-08T10:00:00Z" })).toHaveLength(0);
    expect(prazosParaAvisar({ hoje: "2026-12-06", reservas: [], ofertas: of, preReservas: [], agora: "2026-12-09T17:00:00Z" })[0].vencido).toBe(false);
  });
  it("mensagens", () => {
    expect(mensagemLembretePrazo("Olá!", "2026-12-10", "2026-12-07T17:30:00Z", false)).toContain("até 07/12 às 14:30");
    expect(mensagemLembretePrazo("Olá!", "2026-12-10", "2026-12-07T17:30:00Z", true)).toContain("passo para a próxima pessoa da fila");
  });
});
