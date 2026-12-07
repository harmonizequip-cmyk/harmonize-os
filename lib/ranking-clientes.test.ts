import { describe, expect, it } from "vitest";
import { melhores, piores, rankingDasClientes, semAlugar, type LocacaoRanking } from "./ranking-clientes";

const hoje = "2026-12-07";
const loc = (client_id: string, event_date: string, extra: Partial<LocacaoRanking> = {}): LocacaoRanking => ({
  client_id,
  event_date,
  pago_em: event_date,
  lucro: 2000,
  faturado: 2500,
  saldo: 0,
  ...extra,
});

const locacoes = [
  // boa: 4 no ano, paga no dia, com reserva
  loc("boa", "2026-03-01"), loc("boa", "2026-06-01"), loc("boa", "2026-09-01"), loc("boa", "2026-11-20"),
  // media: 2 no ano, paga em 10 dias
  loc("media", "2026-05-10", { pago_em: "2026-05-20", lucro: 1500 }), loc("media", "2026-10-10", { pago_em: "2026-10-20", lucro: 1500 }),
  // ruim: 1 no ano, deve há mais de 15 dias, cancelou 2 vezes
  loc("ruim", "2026-10-01", { pago_em: null, saldo: 800, lucro: 600 }),
  // sumida: última em 2025
  loc("sumida", "2024-08-01"), loc("sumida", "2025-02-01"),
  // futura não conta
  loc("boa", "2026-12-20"),
];

describe("ranking das clientes", () => {
  const lista = rankingDasClientes(locacoes, [{ client_id: "ruim", date_start: "2026-08-01" }, { client_id: "ruim", date_start: "2026-09-01" }], new Set(["boa"]), hoje);
  const porId = new Map(lista.map((c) => [c.client_id, c]));

  it("dá a nota pelas cinco partes", () => {
    const boa = porId.get("boa")!;
    expect(boa.locacoes12m).toBe(4);
    expect(boa.partes).toEqual({ lucro: 35, frequencia: 25, recencia: 15, pagamento: 15, confianca: 10 });
    expect(boa.nota).toBe(100);
    const ruim = porId.get("ruim")!;
    expect(ruim.partes.pagamento).toBe(0);
    expect(ruim.partes.confianca).toBe(2);
    expect(ruim.motivos.map((m) => m.texto)).toContain("Deve R$ 800 há 67 dias");
    expect(porId.get("sumida")!.diasSemAlugar).toBe(674);
  });

  it("melhores, piores e sem alugar", () => {
    expect(melhores(lista).map((c) => c.client_id)[0]).toBe("boa");
    expect(piores(lista).map((c) => c.client_id)).toEqual(["ruim", "media", "boa"]);
    expect(semAlugar(lista).map((c) => c.client_id)).toEqual(["sumida", "ruim", "media"]);
    expect(semAlugar(lista, "ritmo").map((c) => c.client_id)).toEqual(["sumida"]);
    expect(porId.get("sumida")!.passouDoRitmo).toBe(674 - 184);
  });
});
