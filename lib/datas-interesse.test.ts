import { describe, expect, it } from "vitest";
import { cabeNoMes, datasNoMes, dentroDoLimitePorMes, MAX_DATAS_POR_MES } from "./datas-interesse";

describe("limite de datas por mês", () => {
  it("é 3 por mês", () => expect(MAX_DATAS_POR_MES).toBe(3));
  it("conta as marcadas e as já pedidas do mesmo mês", () => {
    expect(datasNoMes("2027-01-20", ["2027-01-05", "2027-02-01"], ["2027-01-10", "2027-01-05"])).toBe(2);
    expect(cabeNoMes("2027-01-20", ["2027-01-05"], ["2027-01-10"])).toBe(true);
    expect(cabeNoMes("2027-01-20", ["2027-01-05", "2027-01-06"], ["2027-01-10"])).toBe(false);
    // Fevereiro não conta para janeiro.
    expect(cabeNoMes("2027-02-20", ["2027-01-05", "2027-01-06", "2027-01-07"])).toBe(true);
  });
  it("corta o que passa do limite", () => {
    expect(dentroDoLimitePorMes(["2027-01-09", "2027-01-05", "2027-01-06", "2027-01-07", "2027-02-01"])).toEqual(["2027-01-05", "2027-01-06", "2027-01-07", "2027-02-01"]);
    expect(dentroDoLimitePorMes(["2027-01-05", "2027-01-06"], ["2027-01-20", "2027-01-21"])).toEqual(["2027-01-05"]);
  });
});
