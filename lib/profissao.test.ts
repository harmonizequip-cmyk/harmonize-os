import { describe, expect, it } from "vitest";
import { PROFISSOES, ehProfissao, perguntaEspecialidade, profissaoDoTexto, textoProfissao } from "./profissao";

describe("profissão", () => {
  it("lista fechada", () => {
    expect(PROFISSOES.map((p) => p.id)).toEqual([
      "biomedica",
      "dentista",
      "medica",
      "esteticista",
      "fisioterapeuta",
      "enfermeira",
      "farmaceutica",
      "dona_clinica",
      "outra",
    ]);
    expect(ehProfissao("dentista")).toBe(true);
    expect(ehProfissao("advogada")).toBe(false);
  });

  it("pergunta a especialidade só para médica, dentista e outra", () => {
    expect(perguntaEspecialidade("medica")?.rotulo).toBe("Especialidade");
    expect(perguntaEspecialidade("dentista")?.rotulo).toBe("Especialidade");
    expect(perguntaEspecialidade("outra")?.rotulo).toBe("Qual profissão?");
    expect(perguntaEspecialidade("biomedica")?.rotulo).toBe("Especialidade");
    expect(perguntaEspecialidade("dona_clinica")?.rotulo).toBe("Sua formação ou especialidade");
    expect(perguntaEspecialidade(null)).toBeNull();
    expect(PROFISSOES.every((p) => perguntaEspecialidade(p.id))).toBe(true);
  });

  it("texto da ficha", () => {
    expect(textoProfissao("medica", "Dermatologia")).toBe("Médica(o) · Dermatologia");
    expect(textoProfissao("biomedica", "Estética")).toBe("Biomédica(o) · Estética");
    expect(textoProfissao("dona_clinica", "")).toBe("Dona(o) de clínica");
    expect(profissaoDoTexto("Dona de clínica")).toBe("dona_clinica");
    expect(profissaoDoTexto("Proprietária")).toBe("dona_clinica");
    expect(profissaoDoTexto("Biomédica e dona de clínica")).toBe("biomedica");
    expect(textoProfissao("outra", "Cosmetóloga")).toBe("Cosmetóloga");
    expect(textoProfissao("outra", "")).toBe("Outra profissão");
    expect(textoProfissao(null, "x")).toBeNull();
  });

  it("lê a profissão escrita à mão", () => {
    expect(profissaoDoTexto("Biomédica esteta")).toBe("biomedica");
    expect(profissaoDoTexto("Cirurgiã-dentista")).toBe("dentista");
    expect(profissaoDoTexto("Odontologia")).toBe("dentista");
    expect(profissaoDoTexto("Médica dermatologista")).toBe("medica");
    expect(profissaoDoTexto("Dermatologista")).toBe("medica");
    expect(profissaoDoTexto("ESTETICISTA")).toBe("esteticista");
    expect(profissaoDoTexto("Fisioterapeuta dermatofuncional")).toBe("fisioterapeuta");
    expect(profissaoDoTexto("Enfermeira")).toBe("enfermeira");
    expect(profissaoDoTexto("Farmacêutica")).toBe("farmaceutica");
    expect(profissaoDoTexto("Cosmetóloga")).toBe("outra");
    expect(profissaoDoTexto("  ")).toBeNull();
  });
});
