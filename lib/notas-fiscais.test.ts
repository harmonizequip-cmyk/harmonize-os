import { describe, expect, it } from "vitest";
import {
  caminhoAnexo,
  diasDesdePedido,
  ehFaltaSqlNotas,
  filtrarPorAba,
  mensagemNotaParaCliente,
  mimeDoAnexo,
  nomeParaCliente,
  notaDaLocacao,
  notasPorLocacao,
  pedidaAtrasada,
  problemaNota,
  resumoNotas,
  situacaoDaNota,
  tipoDoAnexo,
  type LinhaNota,
  type NotaFiscal,
} from "./notas-fiscais";

function nota(p: Partial<NotaFiscal>): NotaFiscal {
  return {
    id: "n1",
    client_id: "c1",
    rental_id: "r1",
    status: "pedida",
    numero: null,
    data_emissao: null,
    valor: 1000,
    observacao: null,
    arquivo_path: null,
    arquivo_nome: null,
    xml_path: null,
    xml_nome: null,
    pedida_em: "2026-12-10T13:00:00Z",
    enviada_cliente_em: null,
    created_at: "2026-12-10T13:00:00Z",
    ...p,
  };
}

describe("notas fiscais", () => {
  it("escolhe a nota que vale: emitida antes de pedida, cancelada não conta", () => {
    expect(notaDaLocacao([])).toBeNull();
    const pedida = nota({ id: "a", status: "pedida" });
    const emitida = nota({ id: "b", status: "emitida", numero: "1", created_at: "2026-12-01T00:00:00Z" });
    expect(notaDaLocacao([pedida, emitida])?.id).toBe("b");
    expect(notaDaLocacao([nota({ status: "cancelada" })])).toBeNull();
    expect(notaDaLocacao([nota({ id: "d", status: "dispensada" }), pedida])?.id).toBe("a");
  });

  it("situação da locação", () => {
    expect(situacaoDaNota(null)).toBe("sem_nota");
    expect(situacaoDaNota(nota({ status: "cancelada" }))).toBe("sem_nota");
    expect(situacaoDaNota(nota({ status: "pedida" }))).toBe("pedida");
    expect(situacaoDaNota(nota({ status: "emitida" }))).toBe("emitida");
    expect(situacaoDaNota(nota({ status: "emitida", enviada_cliente_em: "2026-12-11T10:00:00Z" }))).toBe("enviada");
    expect(situacaoDaNota(nota({ status: "dispensada" }))).toBe("dispensada");
  });

  it("agrupa por locação e ignora avulsa", () => {
    const m = notasPorLocacao([nota({ id: "a" }), nota({ id: "b", rental_id: null }), nota({ id: "c", rental_id: "r2" })]);
    expect(m.get("r1")?.length).toBe(1);
    expect(m.get("r2")?.length).toBe(1);
    expect(m.size).toBe(2);
  });

  it("dias desde o pedido pelo dia de Brasília", () => {
    // 01h UTC do dia 11 ainda é dia 10 em Brasília
    const n = nota({ pedida_em: "2026-12-11T01:00:00Z" });
    expect(diasDesdePedido(n, "2026-12-13")).toBe(3);
    expect(pedidaAtrasada(n, "2026-12-13")).toBe(true);
    expect(pedidaAtrasada(n, "2026-12-12")).toBe(false);
    expect(diasDesdePedido(nota({ status: "emitida" }), "2026-12-13")).toBeNull();
  });

  it("resumo e abas", () => {
    const linhas: LinhaNota[] = [
      { rentalId: "1", clientId: "c", cliente: "A", data: "2026-12-01", dataFim: null, valor: 1000, nota: null, situacao: "sem_nota" },
      { rentalId: "2", clientId: "c", cliente: "B", data: "2026-12-02", dataFim: null, valor: 2000, nota: nota({ status: "pedida" }), situacao: "pedida" },
      { rentalId: "3", clientId: "c", cliente: "C", data: "2026-12-03", dataFim: null, valor: 3000, nota: nota({ status: "emitida", valor: 2900 }), situacao: "emitida" },
      { rentalId: "4", clientId: "c", cliente: "D", data: "2026-12-04", dataFim: null, valor: 500, nota: nota({ status: "emitida", valor: 500 }), situacao: "enviada" },
      { rentalId: "5", clientId: "c", cliente: "E", data: "2026-12-05", dataFim: null, valor: 700, nota: nota({ status: "dispensada" }), situacao: "dispensada" },
    ];
    const r = resumoNotas(linhas);
    expect(r).toEqual({ locacoes: 5, semNota: 1, pedidas: 1, emitidas: 2, dispensadas: 1, valorLocacoes: 7200, valorEmitido: 3400, valorSemNota: 1000 });
    expect(filtrarPorAba(linhas, "sem_nota").map((l) => l.rentalId)).toEqual(["1"]);
    expect(filtrarPorAba(linhas, "pedidas").map((l) => l.rentalId)).toEqual(["2"]);
    expect(filtrarPorAba(linhas, "emitidas").map((l) => l.rentalId)).toEqual(["3", "4"]);
    expect(filtrarPorAba(linhas, "todas").length).toBe(5);
  });

  it("tipo, mime e caminho do anexo", () => {
    expect(tipoDoAnexo("nota.PDF", "")).toBe("arquivo");
    expect(tipoDoAnexo("foto.jpg", "image/jpeg")).toBe("arquivo");
    expect(tipoDoAnexo("nfse.xml", "text/xml")).toBe("xml");
    expect(tipoDoAnexo("planilha.xlsx", "application/vnd")).toBeNull();
    expect(mimeDoAnexo("nfse.xml", "")).toBe("application/xml");
    expect(mimeDoAnexo("nfse.xml", "text/xml")).toBe("application/xml");
    expect(mimeDoAnexo("n.pdf", "application/octet-stream")).toBe("application/pdf");
    expect(caminhoAnexo("abc", "arquivo", "Nota 12.PDF", 5)).toBe("n/abc/arquivo-5.pdf");
    expect(caminhoAnexo("abc", "xml", "semextensao", 5)).toBe("n/abc/xml-5.semextensao");
    expect(caminhoAnexo("abc", "xml", "a.xml", 5)).toBe("n/abc/xml-5.xml");
  });

  it("nome do arquivo e mensagem para a cliente", () => {
    expect(nomeParaCliente({ numero: "123", arquivo_nome: "x.pdf" }, "Camila")).toBe("Nota fiscal 123 - Camila.pdf");
    expect(nomeParaCliente({ numero: null, arquivo_nome: "foto.jpg" }, "A/B")).toBe("Nota fiscal - AB.jpg");
    expect(mensagemNotaParaCliente("Olá, Dra. Camila!", "123", "10/12/2026")).toBe(
      "Olá, Dra. Camila! Segue a nota fiscal nº 123 da locação de 10/12/2026. Qualquer dúvida, é só me chamar."
    );
  });

  it("confere o formulário", () => {
    const base = { status: "emitida" as const, numero: "1", dataEmissao: "2026-12-10", valor: 100, hoje: "2026-12-14" };
    expect(problemaNota(base)).toBeNull();
    expect(problemaNota({ ...base, numero: " " })).toBe("Informe o número da nota.");
    expect(problemaNota({ ...base, dataEmissao: "" })).toBe("Informe a data de emissão.");
    expect(problemaNota({ ...base, valor: null })).toBe("Informe o valor da nota.");
    expect(problemaNota({ ...base, dataEmissao: "2026-12-15" })).toBe("A data de emissão não pode ser depois de hoje.");
    expect(problemaNota({ ...base, status: "pedida", numero: "", dataEmissao: "", valor: null })).toBeNull();
    expect(problemaNota({ ...base, valor: 0 })).toBe("O valor precisa ser maior que zero.");
  });

  it("reconhece a falta do SQL", () => {
    expect(ehFaltaSqlNotas({ code: "42P01" })).toBe(true);
    expect(ehFaltaSqlNotas({ code: "PGRST205", message: "Could not find the table 'public.notas_fiscais'" })).toBe(true);
    expect(ehFaltaSqlNotas({ message: "relation \"notas_fiscais\" does not exist" })).toBe(true);
    expect(ehFaltaSqlNotas({ code: "42501", message: "permission denied" })).toBe(false);
    expect(ehFaltaSqlNotas(null)).toBe(false);
  });
});

import { ehNotaJunta, numeroOuSem, NUMERO_SEM } from "./notas-fiscais";

describe("já emitida", () => {
  it("sem número grava s/n; com número, limpa e corta em 40", () => {
    expect(numeroOuSem("  ")).toBe(NUMERO_SEM);
    expect(numeroOuSem(" 1234 ")).toBe("1234");
    expect(numeroOuSem("x".repeat(50))).toHaveLength(40);
  });
  it("reconhece a nota pedida junto com outras", () => {
    expect(ehNotaJunta("Pedida numa nota só junto com as locações de 01/12/2026, 15/12/2026 (total R$ 8.088,64).")).toBe(true);
    expect(ehNotaJunta("Outra coisa")).toBe(false);
    expect(ehNotaJunta(null)).toBe(false);
  });
});
