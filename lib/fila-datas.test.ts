import { describe, expect, it } from "vitest";
import { anotacaoManterNaFila, contaComoPedido, datasNaFilaDaCliente, filaCompleta, filaPorData, mensagemDataNaFila } from "./fila-datas";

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
    expect(mensagemDataNaFila("Olá, Renata!", "2026-12-10")).toBe("Olá, Renata! Você me pediu o dia 10/12 e ele está livre para você. Quer que eu já reserve o HIPRO?");
  });
});
