import { describe, expect, it } from "vitest";
import {
  anotacaoAvisoListaEspera,
  anotacaoInteresse,
  avisosListaEspera,
  clienteAvisada,
  mensagemListaEspera,
  anotacaoDisputa,
  avisosDisputa,
  disputasParaAvisar,
  mensagemOutraInteressada,
  situacaoInteresse,
  alertasDaFila,
  anotacaoOutrasDatas,
  avisosOutrasDatas,
  mensagemOutrasDatas,
} from "./lista-espera";
import { contaComoPedido, filaCompleta, ofertasDasAnotacoes } from "./fila-datas";
import { datasCitadas, falaDeDesistencia } from "./interesse-anotacoes";

const a = (client_id: string, texto: string, created_at: string, origem = "digitada") => ({ client_id, texto, created_at, origem });

describe("lista de espera", () => {
  it("a anotação do interesse entra na fila e o aviso não vira pedido", () => {
    const t = anotacaoInteresse(["2027-01-20", "2027-01-15"], " só  HIPRO 2 ");
    expect(t).toBe("Interesse em data (lista de espera, ainda não é reserva): 15/01/2027, 20/01/2027. Obs.: só HIPRO 2");
    expect(contaComoPedido({ texto: t, origem: "digitada" })).toBe(true);
    const aviso = anotacaoAvisoListaEspera(["2027-01-15"]);
    expect(aviso).toBe("Cliente avisada da lista de espera (ainda não é reserva): 15-01-2027.");
    expect(datasCitadas(aviso, "2026-12-08")).toEqual([]);
    expect(falaDeDesistencia(aviso)).toBe(false);
    const { filas } = filaCompleta([a("ana", t, "2026-12-08T12:00:00Z"), a("ana", aviso, "2026-12-08T12:01:00Z")], "2026-12-08");
    expect([...filas.keys()]).toEqual(["2027-01-15", "2027-01-20"]);
    expect(ofertasDasAnotacoes([a("ana", aviso, "2026-12-08T12:01:00Z")])).toEqual([]);
  });

  it("sabe quem foi avisada, por data, e só depois do pedido", () => {
    const avisos = avisosListaEspera([a("ana", anotacaoAvisoListaEspera(["2027-01-15"]), "2026-12-08T12:01:00.000+00:00")]);
    expect(clienteAvisada({ clientId: "ana", data: "2027-01-15", pediuEm: "2026-12-08T12:00:00Z" }, avisos)).toBe(true);
    expect(clienteAvisada({ clientId: "ana", data: "2027-01-20", pediuEm: "2026-12-08T12:00:00Z" }, avisos)).toBe(false);
    expect(clienteAvisada({ clientId: "ana", data: "2027-01-15", pediuEm: "2026-12-09T12:00:00Z" }, avisos)).toBe(false);
    expect(clienteAvisada({ clientId: "bia", data: "2027-01-15", pediuEm: "2026-12-01T12:00:00Z", ofertaEm: "2026-12-02T12:00:00Z" }, avisos)).toBe(true);
  });

  it("mensagem diz que não é reserva e que precisa pagar a taxa", () => {
    const m = mensagemListaEspera({ saudacao: "Olá, Dra. Ana!", ocupadas: ["2027-01-15"], livres: [], taxa: 250 });
    expect(m).toContain("Anotei seu interesse no dia 15/01 (sexta)");
    expect(m).toContain("*lista de espera*");
    expect(m).toContain("isso ainda *NÃO é uma reserva*");
    expect(m).toContain("Para concluir a reserva, é necessário o pagamento da taxa de reserva (R$ 250,00).");
    expect(m).not.toContain("—");
    const l = mensagemListaEspera({ saudacao: "Olá!", ocupadas: [], livres: ["2027-01-15", "2027-01-16"], agora: "2026-12-08T12:00:00Z" });
    expect(l).toContain("Os dias 15/01 (sexta) e 16/01 (sábado) estão livres agora e ficam separados para você por 24 horas (até 09/12 às 09:00).");
    expect(l).toContain("Para concluir a reserva, é necessário o pagamento da taxa de reserva.");
    expect(l.endsWith("Quer que eu já reserve?")).toBe(true);
  });

  it("situação do pedido", () => {
    expect(situacaoInteresse({ atende: false })).toBe("esperando");
    expect(situacaoInteresse({ atende: true })).toBe("livre_avisar");
    expect(situacaoInteresse({ atende: true, ofertaEm: "x" })).toBe("avisada_prazo");
    expect(situacaoInteresse({ atende: true, ofertaEm: "x", prazoVencido: true })).toBe("prazo_vencido");
    expect(situacaoInteresse({ atende: false, saiu: true })).toBe("saiu_reservou");
  });

  it("outra pessoa quer a mesma data: avisa quem pediu primeiro", () => {
    const t = anotacaoDisputa("2027-01-15");
    expect(t).toBe("Avisei que outra pessoa também quer o dia 15-01-2027 (a preferência é dela).");
    expect(datasCitadas(t, "2026-12-08")).toEqual([]);
    expect(ofertasDasAnotacoes([a("ana", t, "2026-12-08T12:00:00Z")])).toEqual([]);
    const fila = [
      { clientId: "ana", pediuEm: "2026-12-01T12:00:00Z" },
      { clientId: "bia", pediuEm: "2026-12-08T12:00:00Z" },
    ];
    expect(disputasParaAvisar([{ data: "2027-01-15", atende: true, fila }], new Map())).toEqual([{ data: "2027-01-15", atende: true, primeira: "ana", outras: 1 }]);
    const avisos = avisosDisputa([a("ana", t, "2026-12-08T13:00:00Z")]);
    expect(disputasParaAvisar([{ data: "2027-01-15", atende: true, fila }], avisos)).toEqual([]);
    // Chegou mais uma depois do aviso: avisa de novo.
    const fila3 = [...fila, { clientId: "cris", pediuEm: "2026-12-09T12:00:00Z" }];
    expect(disputasParaAvisar([{ data: "2027-01-15", atende: false, fila: fila3 }], avisos)).toHaveLength(1);
    // Uma só na fila: nada.
    expect(disputasParaAvisar([{ data: "2027-01-15", atende: true, fila: fila.slice(0, 1) }], new Map())).toEqual([]);
    const m = mensagemOutraInteressada({ saudacao: "Oi, Ana!", data: "2027-01-15", livre: true, taxa: 250, agora: "2026-12-08T12:00:00Z" });
    expect(m).toContain("Outra pessoa também pediu o dia 15/01 (sexta). Como você pediu primeiro, a preferência é sua.");
    expect(m).toContain("taxa de reserva (R$\u00a0250,00) em até 24 horas (até 09/12 às 09:00)");
    expect(m).not.toContain("—");
    expect(mensagemOutraInteressada({ saudacao: "Oi!", data: "2027-01-15", livre: false })).toContain("Ainda tem interesse nessa data?");
  });

  it("data livre que outra pessoa pediu antes vai para a espera", () => {
    const m = mensagemListaEspera({ saudacao: "Oi!", ocupadas: [], livres: [], comFila: ["2027-01-15"] });
    expect(m).toContain("O dia 15/01 (sexta) já foi pedido por outra pessoa antes de você, então você entrou na *lista de espera*");
    expect(m.endsWith("Qualquer dúvida, é só me chamar.")).toBe(true);
  });
});

describe("etapa 2: data livre, chegando e passou sem vaga", () => {
  it("a anotação de outras datas não vira pedido nem desistência", () => {
    const t = anotacaoOutrasDatas("2027-01-15");
    expect(t).toBe("Ofereci outras datas no lugar do dia 15-01-2027 (sem vaga).");
    expect(datasCitadas(t, "2026-12-09")).toEqual([]);
    expect(falaDeDesistencia(t)).toBe(false);
    expect(ofertasDasAnotacoes([a("ana", t, "2026-12-09T12:00:00Z")])).toEqual([]);
    const m = avisosOutrasDatas([a("ana", t, "2026-12-09T12:00:00Z"), a("ana", t, "2026-12-10T12:00:00Z")]);
    expect(m.get("ana|2027-01-15")).toBe("2026-12-10T12:00:00Z");
  });

  it("filaCompleta com desde lê as datas que já passaram", () => {
    const t = anotacaoInteresse(["2026-12-05"]);
    const an = [a("ana", t, "2026-11-20T12:00:00Z")];
    expect(filaCompleta(an, "2026-12-09").filas.size).toBe(0);
    expect([...filaCompleta(an, "2026-12-09", [], "2026-11-24").filas.keys()]).toEqual(["2026-12-05"]);
  });

  it("separa data livre sem aviso, chegando sem vaga e passou sem vaga", () => {
    const p = (clientId: string, extra: Record<string, unknown> = {}) => ({ clientId, pediuEm: "2026-12-01T12:00:00Z", ...extra });
    const r = alertasDaFila(
      [
        { data: "2026-12-12", atende: true, fila: [p("ana")] },
        { data: "2026-12-13", atende: true, fila: [p("bia", { ofertaEm: "2026-12-08T10:00:00Z" })] },
        { data: "2026-12-14", atende: true, fila: [p("caio", { ofertaEm: "2026-12-02T10:00:00Z", prazoVencido: true }), p("dani")] },
        { data: "2026-12-15", atende: false, fila: [p("edu"), p("fia", { outrasDatasEm: "2026-12-05T10:00:00Z" }), p("gil", { naoAvisada: true })] },
        { data: "2026-12-30", atende: false, fila: [p("hugo")] },
      ],
      [{ data: "2026-12-05", fila: [p("ivo"), p("jo", { outrasDatasEm: "2026-12-06T10:00:00Z" })] }],
      "2026-12-09",
      "2026-12-16"
    );
    expect(r.liberadas.map((l) => `${l.data}:${l.pessoa.clientId}`)).toEqual(["2026-12-12:ana", "2026-12-14:dani"]);
    expect(r.chegando).toEqual([{ data: "2026-12-15", pessoas: [p("edu")] }]);
    expect(r.passaram).toEqual([{ data: "2026-12-05", pessoas: [p("ivo")] }]);
  });

  it("outras datas oferecidas antes de um pedido novo não contam", () => {
    const r = alertasDaFila([], [{ data: "2026-12-05", fila: [{ clientId: "ana", pediuEm: "2026-12-03T12:00:00Z", outrasDatasEm: "2026-12-02T12:00:00Z" }] }], "2026-12-09", "2026-12-16");
    expect(r.passaram).toHaveLength(1);
  });

  it("mensagem de outras datas fala da espera ou de que passou", () => {
    expect(mensagemOutrasDatas({ saudacao: "Olá, Ana!", data: "2027-01-15", passou: false })).toContain("continua sem vaga");
    expect(mensagemOutrasDatas({ saudacao: "Olá, Ana!", data: "2027-01-15", passou: true })).toContain("acabou não abrindo vaga");
    expect(mensagemOutrasDatas({ saudacao: "Olá, Ana!", data: "2027-01-15", passou: true })).not.toContain("—");
  });
});
