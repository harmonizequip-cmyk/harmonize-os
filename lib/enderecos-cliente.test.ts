import { describe, expect, it } from "vitest";
import { comLocalDaReserva, lerEnderecosExtras, lerLocal, locaisDaCliente, mesmoLocal, textoLocal } from "./enderecos-cliente";

describe("endereços de atendimento", () => {
  it("lê um local e exige cidade", () => {
    expect(lerLocal({ endereco: " rua a,  10 ", cidade: "Santa Cruz do Capibaribe", uf: "pe" })).toEqual({
      endereco: "RUA A, 10",
      cidade: "SANTA CRUZ DO CAPIBARIBE",
      uf: "PE",
    });
    expect(lerLocal({ endereco: "Rua A" })).toBeNull();
    expect(lerLocal("x")).toBeNull();
    expect(lerLocal(null)).toBeNull();
  });

  it("extras sem repetidos e no máximo 3", () => {
    const l = lerEnderecosExtras([
      { cidade: "Caruaru", endereco: "Rua 1" },
      { cidade: "CARUARU", endereco: "rua 1" },
      { cidade: "Recife" },
      { cidade: "Olinda" },
      { cidade: "Gravatá" },
      { endereco: "sem cidade" },
    ]);
    expect(l.map((x) => x.cidade)).toEqual(["CARUARU", "RECIFE", "OLINDA"]);
    expect(lerEnderecosExtras("nada")).toEqual([]);
  });

  it("principal primeiro, extras sem repetir o principal", () => {
    const locais = locaisDaCliente({
      address: "Rua Principal, 1",
      city: "VITÓRIA DE SANTO ANTÃO",
      state: "PE",
      enderecos_extras: [
        { endereco: "RUA PRINCIPAL, 1", cidade: "Vitória de Santo Antão" },
        { endereco: "Av. B, 2", cidade: "Santa Cruz do Capibaribe", uf: "PE" },
      ],
    });
    expect(locais.map((l) => l.cidade)).toEqual(["VITÓRIA DE SANTO ANTÃO", "SANTA CRUZ DO CAPIBARIBE"]);
    expect(locaisDaCliente({ city: null, enderecos_extras: [{ cidade: "Recife" }] }).map((l) => l.cidade)).toEqual(["RECIFE"]);
    expect(locaisDaCliente(null)).toEqual([]);
  });

  it("mesmo local ignora acento e pontuação", () => {
    expect(mesmoLocal({ cidade: "Vitória", endereco: "Rua A, 1", uf: null }, { cidade: "VITORIA", endereco: "RUA A 1", uf: "PE" })).toBe(true);
    expect(mesmoLocal({ cidade: "Recife", endereco: null, uf: null }, { cidade: "Olinda", endereco: null, uf: null })).toBe(false);
  });

  it("texto do local", () => {
    expect(textoLocal({ cidade: "RECIFE", uf: "PE", endereco: "RUA A" })).toBe("RECIFE - PE");
    expect(textoLocal({ cidade: "RECIFE", uf: null, endereco: "RUA A" }, true)).toBe("RUA A, RECIFE");
    expect(textoLocal(null)).toBe("");
  });

  it("reserva com local próprio troca a cidade e o endereço da cliente", () => {
    const linha = { id: "1", local_atendimento: { cidade: "Santa Cruz do Capibaribe", uf: "PE", endereco: "Av. B, 2" }, clients: { name: "ANA", city: "VITÓRIA", state: "PE", address: "Rua A" } };
    expect(comLocalDaReserva(linha).clients).toEqual({ name: "ANA", city: "SANTA CRUZ DO CAPIBARIBE", state: "PE", address: "AV. B, 2" });
    const sem = { id: "2", local_atendimento: null, clients: { city: "X" } };
    expect(comLocalDaReserva(sem)).toBe(sem);
    expect((comLocalDaReserva({ local_atendimento: { cidade: "Recife" }, clients: [{ city: "X", address: "Y" }] }).clients as any).address).toBe("Y");
  });
});
