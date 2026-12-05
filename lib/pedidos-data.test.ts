import { describe, expect, it } from "vitest";
import {
  dataAtendivel,
  mensagemPedidoLivre,
  mensagemPedidoOutrasDatas,
  mensagemPedidoSemVaga,
  ordenarPedidos,
  rotuloPedidoParaCliente,
  rotuloSituacao,
  situacaoDaData,
} from "./pedidos-data";
import { interessesAnotados } from "./interesse-anotacoes";
import { MESES_A_FRENTE } from "./datas-interesse";
import { readFileSync } from "node:fs";

const vazio = () => ({ hipro_1: new Set<string>(), hipro_2: new Set<string>(), bloqueados: new Set<string>() });

describe("situacaoDaData", () => {
  const hoje = "2026-12-05";
  it("os dois livres, só um, ocupada, bloqueada e já passou", () => {
    const o = vazio();
    o.hipro_1.add("2026-12-07");
    o.hipro_1.add("2026-12-08");
    o.hipro_2.add("2026-12-08");
    o.bloqueados.add("2026-12-09");
    expect(situacaoDaData("2026-12-10", hoje, o)).toEqual({ tipo: "livre" });
    expect(situacaoDaData("2026-12-07", hoje, o)).toEqual({ tipo: "um", hipro: "hipro_2" });
    expect(situacaoDaData("2026-12-08", hoje, o)).toEqual({ tipo: "ocupado" });
    expect(situacaoDaData("2026-12-09", hoje, o)).toEqual({ tipo: "bloqueado" });
    expect(situacaoDaData("2026-12-05", hoje, o)).toEqual({ tipo: "passou" });
    expect(rotuloSituacao({ tipo: "um", hipro: "hipro_2" })).toBe("Só o HIPRO 2 livre");
    expect(dataAtendivel({ tipo: "um", hipro: "hipro_1" })).toBe(true);
    expect(dataAtendivel({ tipo: "ocupado" })).toBe(false);
  });
});

describe("mensagens de resposta", () => {
  it("uma data e várias, sem travessão", () => {
    const um = mensagemPedidoLivre("Olá, Dra. Nalva!", ["2026-12-07"]);
    expect(um).toContain("O dia 07/12 está livre");
    const varias = mensagemPedidoOutrasDatas("Olá, Nalva!", ["2026-12-15", "2026-12-08", "2026-12-10"]);
    expect(varias).toContain("Os dias 08/12, 10/12 e 15/12 já estão reservados");
    expect(mensagemPedidoSemVaga("Olá!", ["2026-12-08"])).toContain("lista de espera");
    for (const t of [um, varias]) expect(t).not.toMatch(/[—–]/);
  });
});

describe("ordenarPedidos e rótulo da cliente", () => {
  it("abertos primeiro (mais antigo antes), depois os outros do mais novo", () => {
    const l = ordenarPedidos([
      { id: "a", status: "respondido", created_at: "2026-12-01T10:00:00Z" },
      { id: "b", status: "aberto", created_at: "2026-12-04T10:00:00Z" },
      { id: "c", status: "aberto", created_at: "2026-12-02T10:00:00Z" },
      { id: "d", status: "cancelado", created_at: "2026-12-03T10:00:00Z" },
    ] as any);
    expect(l.map((p: any) => p.id)).toEqual(["c", "b", "d", "a"]);
    expect(rotuloPedidoParaCliente({ status: "aberto", resposta: null })).toContain("vai responder");
  });
});

describe("pedido do portal no Encaixe", () => {
  it("o texto da anotação vira data pedida, e o cancelamento tira a data", () => {
    const pedido = { client_id: "x", texto: "Pediu pelo portal as datas: 08/12/2026, 15/12/2026. Interesse em alugar.", created_at: "2026-12-05T12:00:00Z" };
    const m = interessesAnotados([pedido], "2026-12-05");
    expect(m.get("x")?.datas).toEqual(["2026-12-08", "2026-12-15"]);
    const desistiu = { client_id: "x", texto: "Desistiu pelo portal do pedido das datas: 08/12/2026.", created_at: "2026-12-05T13:00:00Z" };
    expect(interessesAnotados([pedido, desistiu], "2026-12-05").get("x")?.datas).toEqual(["2026-12-15"]);
    const tudo = { ...desistiu, texto: "Desistiu pelo portal do pedido das datas: 08/12/2026, 15/12/2026." };
    expect(interessesAnotados([pedido, tudo], "2026-12-05").has("x")).toBe(false);
  });

  it("o SQL grava o mesmo formato que o Encaixe lê", () => {
    const sql = readFileSync("migrations/2026-12-05-pedidos-de-data-portal.sql", "utf8");
    expect(sql).toContain("'Pediu pelo portal as datas: '");
    expect(sql).toContain("'Desistiu pelo portal do pedido das datas: '");
    expect(sql).toContain("to_char(d, 'DD/MM/YYYY')");
    expect(sql).toContain("interval '6 months'");
    expect(MESES_A_FRENTE).toBe(3);
  });
});

import { lerMinhasReservas, rotuloReserva } from "./pedidos-data";

describe("minhas reservas", () => {
  it("lê só linhas válidas e diz pré-reserva ou reservado", () => {
    const l = lerMinhasReservas([{ id: "1", data: "2026-12-08", situacao: "pre_reserva", taxa_valor: 200 }, { data: "x" }, null, { id: "2", data: "2026-12-14", situacao: "reservado" }]);
    expect(l.map((r) => r.id)).toEqual(["1", "2"]);
    expect(rotuloReserva(l[0]).titulo).toBe("Pré-reserva");
    expect(rotuloReserva(l[0]).detalhe).toContain("R$");
    expect(rotuloReserva(l[1]).titulo).toBe("Reservado");
    expect(lerMinhasReservas(null)).toEqual([]);
  });
});
