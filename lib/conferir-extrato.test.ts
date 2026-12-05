import { describe, expect, it } from "vitest";
import {
  agruparFaltas,
  categoriaSugerida,
  compararExtrato,
  contraparte,
  descricaoSugerida,
  ehRetirada,
  lerExtratoOfx,
  quaseIgual,
  refDoPagamento,
  saldoCaixinha,
  sugestaoDe,
  type ExtratoLido,
  type LancApp,
  type MovExtrato,
} from "./conferir-extrato";

function trn(data: string, valor: number, fitid: string, memo: string) {
  return `<STMTTRN>
<TRNTYPE>${valor < 0 ? "DEBIT" : "CREDIT"}</TRNTYPE>
<DTPOSTED>${data.replace(/-/g, "")}000000[-3:BRT]</DTPOSTED>
<TRNAMT>${valor.toFixed(2)}</TRNAMT>
<FITID>${fitid}</FITID>
<MEMO>${memo}</MEMO>
</STMTTRN>`;
}

const OFX = `OFXHEADER:100
<OFX>
<BANKMSGSRSV1><STMTTRNRS><STMTRS>
<BANKACCTFROM><BANKID>0260</BANKID><ACCTID>123-4</ACCTID></BANKACCTFROM>
<BANKTRANLIST>
<DTSTART>20261101000000[-3:BRT]</DTSTART>
<DTEND>20261130000000[-3:BRT]</DTEND>
${trn("2026-11-01", -3981.63, "f1", "Transferência enviada pelo Pix - NU PAGAMENTOS S/A - 18.236.120/0001-58 - NU PAGAMENTOS - IP (0260) Agência: 1 Conta: 9")}
${trn("2026-11-02", 50, "f2", "Resgate RDB")}
${trn("2026-11-03", 2.5, "f3", "Transferência recebida pelo Pix - MARIA DA SILVA - •••.123.456-•• - BCO DO BRASIL S.A. (0001) Agência: 1 Conta: 2")}
${trn("2026-11-04", 2.5, "f4", "Transferência recebida pelo Pix - JOANA SOUZA - •••.123.456-•• - PICPAY (0380) Agência: 1 Conta: 2")}
${trn("2026-11-05", 3270.7, "f5", "Transferência recebida pelo Pix - YLKA VIRGINIA RIBEIRO GOMES - •••.1 - ITAÚ")}
${trn("2026-11-09", -4000, "f6", "Transferência enviada pelo Pix - Eder Campos de Almeida - •••.1 - NU PAGAMENTOS - IP (0260)")}
${trn("2026-11-10", 1500, "f7", "Transferência recebida pelo Pix - CLINICA X - 1 - STONE")}
${trn("2026-11-12", -720, "f8", "Pagamento de fatura")}
${trn("2026-11-20", 3132.96, "f9", "Transferência recebida pelo Pix - WANESSA - 1 - INTER")}
${trn("2026-11-29", -3000, "f10", "Aplicação RDB")}
${trn("2026-11-15", -195.22, "f11", "Compra no débito - ENERGISA PARAIBA")}
</BANKTRANLIST>
<LEDGERBAL><BALAMT>13660.15</BALAMT></LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1>
</OFX>`;

describe("lerExtratoOfx", () => {
  it("lê conta, período, saldo e movimentos com sinal", () => {
    const e = lerExtratoOfx(OFX);
    expect(e.conta).toBe("123-4");
    expect(e.inicio).toBe("2026-11-01");
    expect(e.fim).toBe("2026-11-30");
    expect(e.saldo).toBe(13660.15);
    expect(e.movs).toHaveLength(11);
    expect(e.movs[0]).toMatchObject({ fitid: "f1", data: "2026-11-01", valor: -3981.63 });
    // Ordenado por data.
    expect(e.movs.map((m) => m.data)).toEqual([...e.movs.map((m) => m.data)].sort());
  });

  it("recusa fatura do cartão e arquivo que não é OFX", () => {
    expect(() => lerExtratoOfx("date,title,amount")).toThrow(/OFX/);
    expect(() => lerExtratoOfx("<OFX><CREDITCARDMSGSRSV1><CCSTMTRS></CCSTMTRS></OFX>")).toThrow(/fatura do cartão/);
  });

  it("numera código repetido no mesmo arquivo", () => {
    const e = lerExtratoOfx(`<OFX><STMTRS><BANKTRANLIST>${trn("2026-11-01", 10, "x", "a")}${trn("2026-11-01", 10, "x", "a")}</BANKTRANLIST></STMTRS></OFX>`);
    expect(e.movs.map((m) => m.fitid)).toEqual(["x", "x#2"]);
  });
});

describe("contraparte e descrição", () => {
  it("tira o nome do Pix e a loja do débito", () => {
    expect(contraparte("Transferência recebida pelo Pix - MARIA DA SILVA - •••.1 - BB")).toBe("MARIA DA SILVA");
    expect(contraparte("Compra no débito - POSTO DO SERTAO")).toBe("POSTO DO SERTAO");
    expect(contraparte("Aplicação RDB")).toBe("Aplicação RDB");
    const m = (memo: string, valor: number): MovExtrato => ({ fitid: "1", data: "2026-11-01", valor, memo });
    expect(descricaoSugerida(m("Transferência recebida pelo Pix - ANA - 1 - BB", 10))).toBe("Pix de ANA");
    expect(descricaoSugerida(m("Transferência enviada pelo Pix - TIM S A - 1 - BB", -31))).toBe("Pix para TIM S A");
    expect(descricaoSugerida(m("Compra no débito - OFFICES PARKING", -12))).toBe("Débito: OFFICES PARKING");
  });
});

describe("sugestões", () => {
  const e = lerExtratoOfx(OFX);
  const por = (id: string) => e.movs.find((m) => m.fitid === id)!;

  it("caixinha, fatura, retirada e lâminas", () => {
    expect(sugestaoDe(por("f2"), "harmonize")).toBe("caixinha");
    expect(sugestaoDe(por("f10"), "pessoal")).toBe("caixinha");
    expect(sugestaoDe(por("f8"), "harmonize")).toBe("fatura");
    expect(sugestaoDe(por("f1"), "harmonize")).toBe("retirada");
    expect(sugestaoDe(por("f6"), "harmonize", "Eder")).toBe("retirada");
    expect(sugestaoDe(por("f6"), "harmonize", "Maria")).toBe("lancar");
    expect(sugestaoDe(por("f3"), "harmonize")).toBe("laminas");
    expect(sugestaoDe(por("f3"), "pessoal")).toBe("lancar");
    expect(sugestaoDe(por("f7"), "harmonize")).toBe("lancar");
  });

  it("retirada só em saída e só com o nome inteiro do dono", () => {
    expect(ehRetirada({ fitid: "1", data: "2026-11-01", valor: 10, memo: por("f6").memo }, "Eder")).toBe(false);
    expect(ehRetirada(por("f6"), "Eder Campos")).toBe(true);
    expect(ehRetirada(por("f6"), "Ed")).toBe(false);
    expect(ehRetirada(por("f6"), "")).toBe(false);
  });

  it("categoria sugerida pelo tipo certo", () => {
    const cats = [
      { id: "cx-s", name: "Caixinha", type: "saida" },
      { id: "cx-e", name: "Caixinha", type: "entrada" },
      { id: "ret", name: "Retiradas", type: "saida" },
      { id: "lam", name: "Lâminas (Laser Dream)", type: "entrada" },
      { id: "luz", name: "Energia elétrica", type: "saida" },
    ];
    expect(categoriaSugerida(por("f2"), "caixinha", cats)).toBe("cx-e");
    expect(categoriaSugerida(por("f10"), "caixinha", cats)).toBe("cx-s");
    expect(categoriaSugerida(por("f1"), "retirada", cats)).toBe("ret");
    expect(categoriaSugerida(por("f3"), "laminas", cats)).toBe("lam");
    expect(categoriaSugerida(por("f11"), "lancar", cats)).toBe("luz");
    expect(categoriaSugerida(por("f7"), "lancar", cats)).toBe("");
  });
});

describe("compararExtrato", () => {
  const e = lerExtratoOfx(OFX);
  const l = (id: string, data: string, valor: number): LancApp => ({ id, data, valor, descricao: id, categoria: null });

  it("bate, parecido, soma de dois, falta e só no app", () => {
    const lancs = [
      l("ylka", "2026-11-05", 3270), // parecido (70 centavos)
      l("clinica", "2026-11-11", 1500), // bate (1 dia depois)
      l("wan1", "2026-11-20", 1566.48), // soma de dois
      l("wan2", "2026-11-21", 1566.48),
      l("fatura", "2026-11-12", -720), // bate
      l("shuenia", "2026-11-14", 6000), // só no app
      l("longe", "2026-11-25", 1500), // mesmo valor, mas longe da data do f7 -> só no app
      l("fora", "2026-12-10", 99), // fora do período: nem aparece
    ];
    const r = compararExtrato(e, lancs, [], { escopo: "harmonize", nomeDono: "Eder" });
    const sit = (id: string) => r.linhas.find((x) => x.mov.fitid === id)!;
    expect(sit("f7").situacao).toBe("bate");
    expect(sit("f7").lancs.map((x) => x.id)).toEqual(["clinica"]);
    expect(sit("f8").situacao).toBe("bate");
    expect(sit("f5").situacao).toBe("parecido");
    expect(sit("f9").situacao).toBe("parecido");
    expect(sit("f9").lancs.map((x) => x.id).sort()).toEqual(["wan1", "wan2"]);
    expect(sit("f3").situacao).toBe("falta");
    expect(r.soNoApp.map((x) => x.id)).toEqual(["shuenia", "longe"]);
    expect(r.contagem).toEqual({ bate: 2, parecido: 2, falta: 7, conferido: 0 });
  });

  it("decidido antes não pergunta de novo e prende o lançamento usado", () => {
    const lancs = [l("clinica", "2026-11-10", 1500), l("ret", "2026-11-09", -4000)];
    const r = compararExtrato(
      e,
      lancs,
      [
        { fitid: "f7", decisao: "ja_estava", transaction_id: "clinica" },
        { fitid: "f2", decisao: "ignorado", transaction_id: null },
        { fitid: "f9|2", decisao: "ja_estava", transaction_id: "ret" },
      ],
      { escopo: "harmonize" },
    );
    expect(r.linhas.find((x) => x.mov.fitid === "f7")).toMatchObject({ situacao: "conferido", decisao: "ja_estava" });
    expect(r.linhas.find((x) => x.mov.fitid === "f2")).toMatchObject({ situacao: "conferido", decisao: "ignorado" });
    // "ret" está preso por outra conferência: não casa com o f6 nem aparece como só no app.
    expect(r.linhas.find((x) => x.mov.fitid === "f6")!.situacao).toBe("falta");
    expect(r.soNoApp).toEqual([]);
  });

  it("separado pelo dono fica como falta e solta o lançamento", () => {
    const lancs = [l("ylka", "2026-11-05", 3270)];
    const r = compararExtrato(e, lancs, [], { escopo: "harmonize", separados: new Set(["f5"]) });
    expect(r.linhas.find((x) => x.mov.fitid === "f5")!.situacao).toBe("falta");
    expect(r.soNoApp.map((x) => x.id)).toEqual(["ylka"]);
  });

  it("não casa entrada com saída", () => {
    const r = compararExtrato(e, [l("x", "2026-11-10", -1500)], [], { escopo: "harmonize" });
    expect(r.linhas.find((x) => x.mov.fitid === "f7")!.situacao).toBe("falta");
  });

  it("quaseIgual: até R$ 1 ou 1%", () => {
    expect(quaseIgual(1056.2, 1056)).toBe(true);
    expect(quaseIgual(2613.68, 2613.62)).toBe(true);
    expect(quaseIgual(4946, 4945.78)).toBe(true);
    expect(quaseIgual(100, 100)).toBe(false); // igual é "bate"
    expect(quaseIgual(50, 48)).toBe(false);
    expect(quaseIgual(5000, 4960)).toBe(true); // 0,8%
    expect(quaseIgual(-10, 10)).toBe(false);
  });
});

describe("agruparFaltas", () => {
  it("lâminas num grupo e mesma pessoa junta", () => {
    const extrato: ExtratoLido = {
      conta: null,
      inicio: "2026-11-01",
      fim: "2026-11-30",
      saldo: null,
      movs: [
        { fitid: "a", data: "2026-11-01", valor: 2.5, memo: "Transferência recebida pelo Pix - ANA - 1 - BB" },
        { fitid: "b", data: "2026-11-02", valor: 2.5, memo: "Transferência recebida pelo Pix - BIA - 1 - BB" },
        { fitid: "c", data: "2026-11-03", valor: -80, memo: "Transferência enviada pelo Pix - RAIZEN SA - 1 - BB" },
        { fitid: "d", data: "2026-11-04", valor: -90, memo: "Transferência enviada pelo Pix - RAIZEN SA - 1 - BB" },
        { fitid: "e", data: "2026-11-05", valor: 500, memo: "Transferência recebida pelo Pix - CEO - 1 - BB" },
      ],
    };
    const r = compararExtrato(extrato, [], [], { escopo: "harmonize" });
    const g = agruparFaltas(r.linhas);
    expect(g.map((x) => [x.titulo, x.linhas.length, x.total])).toEqual([
      ["Lâminas (Pix pequenos)", 2, 5],
      ["RAIZEN SA", 2, -170],
      ["CEO", 1, 500],
    ]);
  });
});

describe("caixinha e fatura", () => {
  it("saldo da caixinha: guardou menos tirou, mais a base", () => {
    const t = [
      { type: "saida", amount: 3000, categoria: "Caixinha" },
      { type: "entrada", amount: "50", categoria: "Caixinha" },
      { type: "saida", amount: 999, categoria: "Retiradas" },
    ];
    expect(saldoCaixinha(t)).toBe(2950);
    expect(saldoCaixinha(t, 1000.1)).toBe(3950.1);
  });

  it("fatura paga pelo pagamento: até o vencimento é a do mês, depois a do mês seguinte", () => {
    expect(refDoPagamento("2026-11-01", 2)).toBe("2026-11");
    expect(refDoPagamento("2026-11-20", 2)).toBe("2026-12");
    expect(refDoPagamento("2026-12-20", 10)).toBe("2027-01");
  });
});
