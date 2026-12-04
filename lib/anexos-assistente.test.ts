import { describe, expect, it } from "vitest";
import { abasDoLivro, lerAba, lerStringsCompartilhadas, limitarTexto, textoDoExcel, textoDoWord, tipoDoArquivo } from "./anexos-assistente";
import { perguntaComAnexos } from "./assistente";

describe("tipoDoArquivo", () => {
  it("separa por extensão e tipo", () => {
    expect(tipoDoArquivo("foto.HEIC", "")).toBe("imagem");
    expect(tipoDoArquivo("x", "image/png")).toBe("imagem");
    expect(tipoDoArquivo("fatura.pdf", "")).toBe("pdf");
    expect(tipoDoArquivo("planilha.xlsx", "")).toBe("xlsx");
    expect(tipoDoArquivo("contrato.docx", "")).toBe("docx");
    expect(tipoDoArquivo("velho.xls", "")).toBe("antigo");
    expect(tipoDoArquivo("velho.doc", "")).toBe("antigo");
    expect(tipoDoArquivo("extrato.csv", "")).toBe("texto");
    expect(tipoDoArquivo("nota", "text/plain")).toBe("texto");
    expect(tipoDoArquivo("video.mp4", "video/mp4")).toBe("nao");
  });
});

describe("Excel", () => {
  const compart = '<sst><si><t>Nome</t></si><si><r><t>Val</t></r><r><t xml:space="preserve">or</t></r></si><si><t>Ana &amp; Cia</t></si></sst>';
  const aba =
    '<worksheet><sheetData>' +
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
    '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"/><c r="C2"><v>1500.5</v></c></row>' +
    '<row r="3"><c r="A3" t="inlineStr"><is><t>Bia</t></is></c></row>' +
    '<row r="4"></row>' +
    "</sheetData></worksheet>";
  it("lê strings compartilhadas, células puladas e texto em linha", () => {
    const s = lerStringsCompartilhadas(compart);
    expect(s).toEqual(["Nome", "Valor", "Ana & Cia"]);
    expect(lerAba(aba, s).linhas).toEqual([["Nome", "", "Valor"], ["Ana & Cia", "", "1500.5"], ["Bia"]]);
  });
  it("corta no limite de linhas", () => {
    const r = lerAba(aba, lerStringsCompartilhadas(compart), 1);
    expect(r.linhas.length).toBe(1);
    expect(r.cortada).toBe(true);
  });
  it("liga as abas pelos rels e monta o texto", () => {
    const wb = '<workbook><sheets><sheet name="Jan" sheetId="1" r:id="rId1"/><sheet name="Fev" sheetId="2" r:id="rId2"/></sheets></workbook>';
    const rels =
      '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="x" Target="/xl/worksheets/sheet2.xml"/></Relationships>';
    expect(abasDoLivro(wb, rels)).toEqual([
      { nome: "Jan", arquivo: "xl/worksheets/sheet1.xml" },
      { nome: "Fev", arquivo: "xl/worksheets/sheet2.xml" },
    ]);
    const texto = textoDoExcel({
      "xl/workbook.xml": wb,
      "xl/_rels/workbook.xml.rels": rels,
      "xl/sharedStrings.xml": compart,
      "xl/worksheets/sheet1.xml": aba,
      "xl/worksheets/sheet2.xml": '<worksheet><sheetData><row r="1"><c r="B1"><v>7</v></c></row></sheetData></worksheet>',
    });
    expect(texto).toBe('Aba "Jan" (3 linhas):\nNome\t\tValor\nAna & Cia\t\t1500.5\nBia\n\nAba "Fev" (1 linhas):\n\t7');
  });
});

describe("Word", () => {
  it("um parágrafo por linha, com tabulação", () => {
    const xml =
      '<w:document><w:body><w:p><w:r><w:t>Contrato de </w:t></w:r><w:r><w:t xml:space="preserve">locação</w:t></w:r></w:p>' +
      "<w:p/><w:p><w:r><w:t>Valor</w:t><w:tab/><w:t>R$ 10</w:t></w:r></w:p></w:body></w:document>";
    expect(textoDoWord(xml)).toBe("Contrato de locação\nValor\tR$ 10");
  });
});

describe("limitarTexto", () => {
  it("corta e avisa sem passar do limite", () => {
    const t = limitarTexto("a".repeat(200), 100);
    expect(t.length).toBe(100);
    expect(t).toContain("cortado");
    expect(limitarTexto("curto", 100)).toBe("curto");
  });
});

describe("perguntaComAnexos (histórico)", () => {
  it("separa a pergunta dos nomes dos arquivos", () => {
    expect(
      perguntaComAnexos([
        { type: "text", text: "[Imagem anexada: não fica guardada; o que foi lido está na resposta seguinte.]" },
        { type: "text", text: '[PDF anexado "fatura.pdf": não fica guardado.]' },
        { type: "text", text: 'Arquivo anexado "extrato.csv" (convertido em texto):\ndata,valor' },
        { type: "text", text: "Confere isso?" },
      ]),
    ).toEqual({ texto: "Confere isso?", anexos: ["imagem", "fatura.pdf", "extrato.csv"] });
  });
});
