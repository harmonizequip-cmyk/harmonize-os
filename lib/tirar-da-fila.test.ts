import { describe, expect, it } from "vitest";
import { anotacaoTirarDaFila, datasDaCliente, filaPorCliente, interessadosPorDia, mensagemConfirmarDatas, mensagemConfirmarDatasSimples, semOfertasDesistidas, vezNaData } from "./tirar-da-fila";
import { anotacaoOferta, filaCompleta } from "./fila-datas";
import { interessesAnotados } from "./interesse-anotacoes";

const a = (client_id: string, texto: string, created_at: string, origem = "digitada") => ({ client_id, texto, created_at, origem });
const pedido = a("nalva", "Pediu pelo portal as datas: 28/12/2026, 29/12/2026, 06/01/2027.", "2026-12-07T22:53:00Z", "portal");

describe("tirar da fila", () => {
  it("tira só a data escolhida", () => {
    const t = anotacaoTirarDaFila(["2026-12-29"]);
    expect(t).toBe("Desistiu da fila de espera (tirada pela Harmonize) das datas: 29/12/2026.");
    const { filas } = filaCompleta([pedido, a("nalva", t, "2026-12-15T10:00:00Z")], "2026-12-15");
    expect(filas.has("2026-12-29")).toBe(false);
    expect(filas.get("2026-12-28")!.map((p) => p.clientId)).toEqual(["nalva"]);
    expect(filas.get("2027-01-06")!.map((p) => p.clientId)).toEqual(["nalva"]);
  });
  it("tira de todas e some do Encaixe", () => {
    const t = anotacaoTirarDaFila(["2027-01-06", "2026-12-28", "2026-12-29"]);
    expect(t).toContain("28/12/2026, 29/12/2026, 06/01/2027");
    const lista = [pedido, a("nalva", t, "2026-12-15T10:00:00Z")];
    expect(filaCompleta(lista, "2026-12-15").filas.size).toBe(0);
    expect(interessesAnotados(lista, "2026-12-15").has("nalva")).toBe(false);
  });
  it("pedir de novo depois volta para o fim", () => {
    const lista = [
      pedido,
      a("ana", "Pediu pelo portal as datas: 29/12/2026.", "2026-12-08T10:00:00Z", "portal"),
      a("nalva", anotacaoTirarDaFila(["2026-12-29"]), "2026-12-15T10:00:00Z"),
      a("nalva", "Pediu pelo portal as datas: 29/12/2026.", "2026-12-15T11:00:00Z", "portal"),
    ];
    expect(filaCompleta(lista, "2026-12-15").filas.get("2026-12-29")!.map((p) => p.clientId)).toEqual(["ana", "nalva"]);
  });
  it("a oferta de quem desistiu depois sai dos prazos", () => {
    const of = [
      { client_id: "nalva", data: "2026-12-29", em: "2026-12-14T10:00:00Z", tipo: "oferta" as const },
      { client_id: "nalva", data: "2026-12-28", em: "2026-12-14T10:00:00Z", tipo: "oferta" as const },
    ];
    const an = [a("nalva", anotacaoTirarDaFila(["2026-12-29"]), "2026-12-15T10:00:00Z"), a("nalva", anotacaoOferta("2026-12-28"), "2026-12-14T10:00:00Z")];
    expect(semOfertasDesistidas(of, an).map((o) => o.data)).toEqual(["2026-12-28"]);
    // Desistência antiga não apaga oferta nova.
    expect(semOfertasDesistidas(of, [a("nalva", anotacaoTirarDaFila(["2026-12-29"]), "2026-12-10T10:00:00Z")])).toHaveLength(2);
  });
  it("lista as datas da cliente", () => {
    const datas = [
      { data: "2027-01-06", fila: [{ clientId: "nalva" }] },
      { data: "2026-12-29", fila: [{ clientId: "ana" }, { clientId: "nalva" }] },
      { data: "2026-12-30", fila: [{ clientId: "ana" }] },
    ];
    expect(datasDaCliente(datas, "nalva")).toEqual(["2026-12-29", "2027-01-06"]);
  });
  it("agrupa por cliente com a posição em cada data", () => {
    const n = { clientId: "nalva", pediuEm: "2026-12-07T10:00:00Z" };
    const r = { clientId: "renata", pediuEm: "2026-12-05T10:00:00Z" };
    const g = filaPorCliente([
      { data: "2027-01-06", situacao: "livre", fila: [n] },
      { data: "2026-12-29", situacao: "um", fila: [r, n] },
      { data: "2026-12-30", situacao: "livre", fila: [r] },
    ]);
    expect(g.map((c) => c.clientId)).toEqual(["renata", "nalva"]);
    expect(g[1].datas).toEqual([
      { data: "2026-12-29", posicao: 2, total: 2, situacao: "um" },
      { data: "2027-01-06", posicao: 1, total: 1, situacao: "livre" },
    ]);
  });
  it("monta as interessadas por dia e acha a vez", () => {
    const cli = (n: string) => ({ display_name: n, name: null });
    const m = interessadosPorDia([
      { data: "2026-12-29", fila: [
        { clientId: "r", pediuEm: "x", origem: "portal", prazoVencido: true, cliente: cli("Renata") },
        { clientId: "n", pediuEm: "y", origem: "digitada", naoAvisada: true, cliente: cli("Nalva") },
      ] },
      { data: "2026-12-30", fila: [] },
    ]);
    expect(Object.keys(m)).toEqual(["2026-12-29"]);
    expect(m["2026-12-29"].map((p) => [p.nome, p.posicao, p.naoAvisada])).toEqual([["Renata", 1, false], ["Nalva", 2, true]]);
    expect(vezNaData(m["2026-12-29"])?.nome).toBe("Nalva");
    expect(vezNaData(undefined)).toBeNull();
  });
});

describe("mensagemConfirmarDatas", () => {
  it("lista as datas em ordem e diz quais estão livres para ela", () => {
    const t = mensagemConfirmarDatas({
      saudacao: "Oi, Nalva!",
      taxa: 300,
      datas: [
        { data: "2026-12-19", posicao: 2, livre: true },
        { data: "2026-12-17", posicao: 1, livre: true },
        { data: "2026-12-22", posicao: 1, livre: false },
      ],
    });
    const l = t.split("\n");
    expect(l[0]).toBe("Oi, Nalva! Você tinha me pedido estas datas:");
    expect(l[2]).toBe("• 17/12 (quinta): livre para você ✅");
    expect(l[3]).toBe("• 19/12 (sábado): ainda sem vaga, você segue na lista de espera");
    expect(l[4]).toContain("22/12 (terça)");
    expect(t).toContain("Vai querer ficar com alguma delas?");
    expect(t).toMatch(/R\$\s300,00/);
    expect(t).not.toContain("—");
  });
  it("sem nenhuma livre pergunta se ainda tem interesse", () => {
    const t = mensagemConfirmarDatas({ saudacao: "Oi!", datas: [{ data: "2026-12-22", posicao: 1, livre: false }] });
    expect(t).toContain("Ainda tem interesse");
    expect(t).toContain("taxa de reserva.");
  });
});

describe("mensagemConfirmarDatasSimples", () => {
  const noite = new Date("2026-12-15T23:30:00Z"); // 20h30 em Brasília
  it("texto do dono, com novas solicitações quando há mais gente na fila", () => {
    const t = mensagemConfirmarDatasSimples({
      saudacao: "Olá, Nalva!",
      agora: noite,
      datas: [
        { data: "2026-12-29", total: 1 },
        { data: "2026-12-28", total: 2 },
        { data: "2027-01-06", total: 1 },
        { data: "2027-01-11", total: 1 },
        { data: "2027-01-13", total: 1 },
      ],
    });
    expect(t).toBe(
      [
        "Olá, Nalva! Boa noite! 😊",
        "",
        "Passando para retomar as datas que você havia solicitado:",
        "",
        "• 28/12 (segunda)",
        "• 29/12 (terça)",
        "• 06/01 (quarta)",
        "• 11/01 (segunda)",
        "• 13/01 (quarta)",
        "",
        "Recebi novas solicitações para algumas dessas datas e gostaria de saber se você pretende confirmar alguma delas, para que eu possa organizar a agenda e verificar a disponibilidade.",
        "",
        "Fico no aguardo do seu retorno! 😊",
      ].join("\n")
    );
    expect(t).not.toMatch(/taxa|R\$|—/);
  });
  it("sem outra pessoa na fila não fala em novas solicitações", () => {
    const t = mensagemConfirmarDatasSimples({ saudacao: "Olá!", agora: new Date("2026-12-15T13:00:00Z"), datas: [{ data: "2026-12-22", total: 1 }] });
    expect(t).toContain("Olá! Bom dia! 😊");
    expect(t).not.toContain("novas solicitações");
    expect(t).toContain("a data que você havia solicitado");
    expect(t).toContain("Gostaria de saber se você pretende confirmá-la");
  });
});
