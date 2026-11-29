import { describe, expect, it } from "vitest";
import { normalizarPlano } from "./planejador";
import { enderecoTriagem, estadoDoLink, mensagemFichaPlanejamento, mensagemLinkTriagem, type LinkTriagem } from "./triagem-link";
import { lerTriagem, registroDoPaciente, respostasDoRegistro, textoTriagemImpressao, classificarTriagem } from "./triagem-hipro";
import { htmlTriagemTermo } from "./planejador-impressao";
import { dadosFichaAssinada } from "./ficha-assinada";

const base = (x: Partial<LinkTriagem>): LinkTriagem => ({
  id: "l1",
  token: "a".repeat(64),
  planejamento_id: "p1",
  sessao: 1,
  created_at: "2026-11-29T10:00:00Z",
  expira_em: "2026-12-06T10:00:00Z",
  respondida_em: null,
  nome: null,
  triagem: null,
  imagem: null,
  ...x,
});

describe("triagem pelo link", () => {
  it("situação do link: nenhum, aguardando, vencido e respondido", () => {
    const agora = new Date("2026-11-30T12:00:00Z");
    expect(estadoDoLink([], "p1", 1, agora).tipo).toBe("nenhum");
    expect(estadoDoLink([base({})], "p1", 1, agora).tipo).toBe("aguardando");
    expect(estadoDoLink([base({})], "p1", 2, agora).tipo).toBe("nenhum");
    expect(estadoDoLink([base({ expira_em: "2026-11-30T00:00:00Z" })], "p1", 1, agora).tipo).toBe("vencido");
    const reg = registroDoPaciente({ anticoagulante: true }, true);
    const e = estadoDoLink([base({ id: "l2", created_at: "2026-11-30T09:00:00Z" }), base({ respondida_em: "2026-11-29T11:00:00Z", nome: "Maria", triagem: reg })], "p1", 1, agora);
    expect(e.tipo).toBe("respondido");
    if (e.tipo === "respondido") expect(e.registro?.nomes).toEqual(["Anticoagulante ou coagulopatia"]);
  });

  it("o paciente só declara: a avaliação da profissional fica para o Colher assinaturas", () => {
    const r = registroDoPaciente({ gestante: true }, true);
    expect(r.situacao).toBe("absoluta");
    expect(r.absolutaConfirmada).toBe(false);
    expect(r.termo.aceito).toBe(true);
    expect(textoTriagemImpressao(r)).toContain("O paciente declarou contraindicação absoluta");
    const resp = respostasDoRegistro(r);
    expect(resp.marcadas).toEqual({ gestante: true });
    expect(classificarTriagem(resp).podeSeguir).toBe(false);
  });

  it("guarda e lê quem respondeu pelo link", () => {
    const r = { ...registroDoPaciente({}, true), link: { nome: "Maria", em: "2026-11-29T14:00:00Z" } };
    const lido = lerTriagem({ triagem: JSON.parse(JSON.stringify(r)) });
    expect(lido?.link?.nome).toBe("Maria");
    expect(textoTriagemImpressao(lido!)).toContain("Respondida pelo paciente pelo link em 29/11/2026");
  });

  it("mensagens e endereço", () => {
    const link = enderecoTriagem("https://harmonize-os.vercel.app/", "b".repeat(64));
    expect(link).toBe(`https://harmonize-os.vercel.app/triagem/${"b".repeat(64)}`);
    const m = mensagemLinkTriagem("MARIA souza", link, "Clínica Bela");
    expect(m).toContain("Olá, Maria!");
    expect(m).toContain("na Clínica Bela");
    expect(m).toContain(link);
    expect(m).not.toContain("—");
    expect(mensagemFichaPlanejamento("paciente", "Maria Souza", 1, 2)).toContain("ficha da Sessão 1");
    expect(mensagemFichaPlanejamento("cliente", "Maria Souza", 1, 1, "Dra. Ana Paula")).toContain("planejamento de Maria Souza");
  });

  it("impressão: em branco e com a resposta", () => {
    const p = normalizarPlano({ paciente: "Maria", data: "2026-12-01", saldoTotal: "6000", sessoesTotal: 1, DATA: {} });
    const branco = htmlTriagemTermo(p, 1, "");
    expect(branco).toContain("Triagem de contraindicações");
    expect(branco).toContain("Li e concordo");
    expect(branco).toContain("Data: ____/____/________");
    const reg = registroDoPaciente({ queloide: true }, true);
    const cheio = htmlTriagemTermo(p, 1, "", new Date(), undefined, { registro: reg, nome: "Maria Souza", em: "2026-11-29T14:00:00Z", src: "data:image/png;base64,AA" });
    expect(cheio).toContain("Assinado pelo link em");
    expect(cheio).toContain("data:image/png;base64,AA");
    expect((cheio.match(/>X</g) ?? []).length).toBe(2); // queloide e "Li e concordo"
  });

  it("ficha do planejamento sem assinatura", () => {
    const p = normalizarPlano({ paciente: "Maria", data: "2026-12-01", saldoTotal: "6000", sessoesTotal: 1, DATA: { jowls: [{ prof: "4.5", dispD: 500, dispE: 500 }] } });
    const f = dadosFichaAssinada(p, 1, [], null);
    expect(f.assinaturas).toEqual([]);
    expect(f.verificacao).toBeNull();
    expect(f.total).toBe(1000);
  });
});
