import { describe, expect, it } from "vitest";
import { horaCurta, horarioParaGravar, problemaHorario, textoHorario } from "./horario";

describe("horário do atendimento", () => {
  it("formata", () => {
    expect(horaCurta("09:00:00")).toBe("09:00");
    expect(horaCurta("9:30")).toBe("09:30");
    expect(horaCurta("25:00")).toBeNull();
    expect(horaCurta(null)).toBeNull();
    expect(textoHorario("08:00:00")).toBe("às 08:00");
    expect(textoHorario("08:00", "12:30:00")).toBe("das 08:00 às 12:30");
    expect(textoHorario("08:00", "07:00")).toBe("às 08:00");
    expect(textoHorario(null, "12:00")).toBeNull();
  });
  it("confere e prepara para gravar", () => {
    expect(problemaHorario("", "")).toBeNull();
    expect(problemaHorario("", "10:00")).toBe("Preencha o horário de início.");
    expect(problemaHorario("10:00", "09:00")).toMatch(/depois do início/);
    expect(problemaHorario("10:00", "")).toBeNull();
    expect(horarioParaGravar("", "10:00")).toEqual({ time_start: null, time_end: null });
    expect(horarioParaGravar("08:00", "")).toEqual({ time_start: "08:00", time_end: null });
  });
});
