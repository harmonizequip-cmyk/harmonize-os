import { describe, expect, it } from "vitest";
import { dadosReservaConfirmada, diaDaSemana, ehReservaConfirmada, mensagemReservaConfirmada } from "./reserva-confirmada";

describe("reserva confirmada", () => {
  it("segue a regra do portal", () => {
    expect(ehReservaConfirmada({ event_type: "hipro_1", taxa_status: "pendente" })).toBe(false);
    expect(ehReservaConfirmada({ event_type: "hipro_1", taxa_status: "paga" })).toBe(true);
    expect(ehReservaConfirmada({ event_type: "hipro_2", taxa_status: "nao_aplica" })).toBe(true);
    expect(ehReservaConfirmada({ event_type: "hipro_2", rental_id: "x" })).toBe(true);
    expect(ehReservaConfirmada({ event_type: "hipro_2", confirmed: true })).toBe(true);
    expect(ehReservaConfirmada({ event_type: "hipro_1", taxa_status: "paga", status: "cancelada" })).toBe(false);
    expect(ehReservaConfirmada({ event_type: "mentoria", taxa_status: "paga" })).toBe(false);
    expect(ehReservaConfirmada({ event_type: "hipro_1", taxa_status: "paga", is_mentoria: true })).toBe(false);
  });

  it("dia da semana", () => {
    expect(diaDaSemana("2026-12-19")).toBe("Sábado");
    expect(diaDaSemana("2026-12-21")).toBe("Segunda-feira");
  });

  it("monta os dados com local da reserva por cima do cadastro", () => {
    const d = dadosReservaConfirmada({
      cliente: "DRA. ANA",
      dateStart: "2026-12-19",
      timeStart: "09:00:00",
      timeEnd: "13:00",
      localAtendimento: { cidade: "PATOS", uf: "PB" },
      cidade: "CAMPINA GRANDE",
      uf: "PB",
      taxaStatus: "paga",
    });
    expect(d).toEqual({
      cliente: "DRA. ANA",
      data: "19/12/2026",
      diaSemana: "Sábado",
      horario: "das 09:00 às 13:00",
      local: "PATOS - PB",
      taxa: "Paga",
    });
  });

  it("vários dias, sem horário, sem local, isenta", () => {
    const d = dadosReservaConfirmada({ cliente: "", dateStart: "2026-12-19", dateEnd: "2026-12-21", taxaStatus: "nao_aplica" });
    expect(d.cliente).toBe("Cliente");
    expect(d.data).toBe("19/12/2026 a 21/12/2026");
    expect(d.diaSemana).toBe("Sábado a Segunda-feira");
    expect(d.horario).toBeNull();
    expect(d.local).toBeNull();
    expect(d.taxa).toBe("Isenta");
  });

  it("mensagem", () => {
    const dados = dadosReservaConfirmada({ cliente: "ANA", dateStart: "2026-12-19", timeStart: "09:00", cidade: "PATOS", uf: "PB", taxaStatus: "paga" });
    const m = mensagemReservaConfirmada({ saudacao: "Olá, Dra. Ana!", dados });
    expect(m).toContain("Olá, Dra. Ana!");
    expect(m).toContain("*confirmada* para sábado, 19/12/2026, às 09:00, em PATOS - PB");
    expect(m).toContain("Recebemos a sua taxa de reserva");
    expect(m).not.toContain("—");
    const isenta = mensagemReservaConfirmada({ saudacao: "Olá!", dados: { ...dados, taxa: "Isenta", local: null, horario: null } });
    expect(isenta).not.toContain("taxa");
    expect(isenta).toContain("para sábado, 19/12/2026. A data");
  });
});
