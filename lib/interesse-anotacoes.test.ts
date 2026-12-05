import { describe, expect, it } from "vitest";
import { datasCitadas, falaDeInteresse, interessesAnotados } from "./interesse-anotacoes";
import { agendaDoEncaixe, hiproLivreNoDia, oportunidadesDeEncaixe } from "./encaixe";
import type { PessoaClassificada } from "./relacionamento";

function pessoa(id: string, cidade: string | null, extra: Partial<PessoaClassificada> = {}): PessoaClassificada {
  return {
    id, nome: `Dra. ${id}`, treatment: "Dra.", displayName: id, whatsapp: "83999990000", cidade,
    stage: "lead", ehCliente: false, parceiro: false, criadoEm: "2026-01-01", locacoes: [],
    proximaReserva: null, ultimoContato: null, deve: 0, tarefasPendentes: 0,
    classe: "fria", valor: "comum", totalFaturado: 0, ultimaLocacao: null, ritmo: null,
    diasSemLocar: null, diasSemContato: 0, cadencia: 30, devida: false, motivo: null, prioridade: 0,
    ...extra,
  };
}

describe("datas citadas na anotação", () => {
  it("lê 'dia 7 de dezembro' (caso da Nalva) e 07/12", () => {
    expect(datasCitadas("mostrou interesse em alugar dia 7 de dezembro mas não tem vaga apenas em Janeiro", "2026-12-05")).toEqual(["2026-12-07"]);
    expect(datasCitadas("quer o 07/12 ou o 15/1", "2026-12-05")).toEqual(["2026-12-07", "2027-01-15"]);
  });
  it("sem ano, vale a próxima; data que já passou há mais de um mês vai para o ano seguinte", () => {
    expect(datasCitadas("pediu 10/03", "2026-12-05")).toEqual(["2027-03-10"]);
    expect(datasCitadas("pediu dia 30 de novembro", "2026-12-02")).toEqual(["2026-11-30"]);
    expect(datasCitadas("15/01/2027", "2026-12-05")).toEqual(["2027-01-15"]);
  });
  it("ignora o que não é data", () => {
    expect(datasCitadas("31/02 e 45/13", "2026-12-05")).toEqual([]);
    expect(datasCitadas("10.000 disparos, 3 sessões", "2026-12-05")).toEqual([]);
  });
});

describe("interesse anotado", () => {
  it("reconhece interesse e espera de vaga", () => {
    expect(falaDeInteresse("Estou aguardando")).toBe(true);
    expect(falaDeInteresse("não tem vaga, me avisa")).toBe(true);
    expect(falaDeInteresse("ela já aluga com a empresa de Recife")).toBe(false);
  });
  it("junta as datas e mostra a anotação com data", () => {
    const m = interessesAnotados(
      [
        { client_id: "nalva", texto: "ela já aluga com a empresa de Recife", created_at: "2026-12-05T13:42:00Z" },
        { client_id: "nalva", texto: "mostrou interesse em alugar dia 7 de dezembro", created_at: "2026-12-05T13:42:01Z" },
        { client_id: "nalva", texto: "Estou aguardando", created_at: "2026-12-05T13:42:02Z" },
        { client_id: "velha", texto: "quer 10/12", created_at: "2026-01-01T10:00:00Z" },
      ],
      "2026-12-05"
    );
    expect(m.get("nalva")?.datas).toEqual(["2026-12-07"]);
    expect(m.get("nalva")?.texto).toContain("dia 7 de dezembro");
    expect(m.has("velha")).toBe(false);
  });
});

describe("encaixe com interesse anotado", () => {
  // 07/12: HIPRO 1 ocupado (Wanessa 7 a 14), HIPRO 2 livre; 06/12 em Caruaru.
  const { ocupados, comCidade, porHipro } = agendaDoEncaixe(
    [
      { date_start: "2026-12-06", date_end: null, event_type: "hipro_1", clients: { city: "Caruaru" } },
      { date_start: "2026-12-07", date_end: "2026-12-14", event_type: "hipro_1", clients: { city: "João Pessoa" } },
    ],
    [],
    "2026-12-04"
  );
  const interesses = interessesAnotados(
    [{ client_id: "nalva", texto: "mostrou interesse em alugar dia 7 de dezembro", created_at: "2026-12-05T13:42:00Z" }],
    "2026-12-05"
  );
  const pessoas = [pessoa("outra", "Gravatá"), pessoa("nalva", "Recife"), pessoa("natal", "Natal")];

  it("acha o HIPRO livre", () => {
    expect(hiproLivreNoDia("2026-12-07", "2026-12-05", porHipro)).toBe("hipro_2");
    expect(hiproLivreNoDia("2026-12-13", "2026-12-05", porHipro)).toBe(null); // domingo
  });

  it("no dia do cancelamento, mostra quem pediu a data primeiro", () => {
    const ops = oportunidadesDeEncaixe({ hoje: "2026-12-05", ocupados, eventos: comCidade, pessoas, somenteDia: "2026-12-07", interesses, porHipro });
    expect(ops).toHaveLength(1);
    expect(ops[0].hiproLivre).toBe("hipro_2");
    expect(ops[0].candidatas[0].pessoa.id).toBe("nalva");
    expect(ops[0].candidatas[0].pediuData).toBe(true);
  });

  it("quem pediu aparece mesmo longe e sem cidade", () => {
    const longe = interessesAnotados(
      [
        { client_id: "natal", texto: "quer o 07/12", created_at: "2026-12-05T10:00:00Z" },
        { client_id: "semcidade", texto: "quer o 07/12", created_at: "2026-12-05T10:00:00Z" },
      ],
      "2026-12-05"
    );
    const ops = oportunidadesDeEncaixe({
      hoje: "2026-12-05", ocupados, eventos: comCidade, pessoas: [...pessoas, pessoa("semcidade", null)], somenteDia: "2026-12-07", interesses: longe, porHipro,
    });
    const ids = ops[0].candidatas.filter((c) => c.pediuData).map((c) => c.pessoa.id);
    expect(ids).toEqual(["natal", "semcidade"]);
    expect(ops[0].candidatas.find((c) => c.pessoa.id === "semcidade")?.km).toBeNull();
  });

  it("na lista geral, dia com um HIPRO só entra se alguém pediu", () => {
    const sem = oportunidadesDeEncaixe({ hoje: "2026-12-05", ocupados, eventos: comCidade, pessoas, diasAFrente: 3, porHipro });
    expect(sem.map((o) => o.data)).not.toContain("2026-12-07");
    const com = oportunidadesDeEncaixe({ hoje: "2026-12-05", ocupados, eventos: comCidade, pessoas, diasAFrente: 3, interesses, porHipro });
    expect(com.find((o) => o.data === "2026-12-07")?.candidatas[0].pessoa.id).toBe("nalva");
  });
});

import { readFileSync } from "node:fs";
import { datasInteresseValidas, gradeDoMes, textoDatasInteresse } from "./datas-interesse";

describe("datas de interesse do formulário", () => {
  it("valida: depois de hoje, sem domingo, sem repetir, no máximo 6", () => {
    expect(datasInteresseValidas(["2026-12-07", "2026-12-07", "2026-12-05", "2026-12-13", "2026-02-30", "x", "2026-12-08"], "2026-12-05")).toEqual([
      "2026-12-07",
      "2026-12-08",
    ]);
    const muitas = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-14"];
    expect(datasInteresseValidas(muitas, "2026-12-05")).toHaveLength(6);
    expect(datasInteresseValidas("nada", "2026-12-05")).toEqual([]);
  });
  it("o texto da anotação é lido pelo Encaixe com o ano certo", () => {
    const texto = textoDatasInteresse(["2026-12-07", "2027-01-15"]);
    expect(texto).toBe("Datas de interesse (pelo formulário): 07/12/2026, 15/01/2027. Se alguma ficar livre, oferecer.");
    expect(datasCitadas(texto, "2026-12-05")).toEqual(["2026-12-07", "2027-01-15"]);
  });
  it("grade do mês: começa no domingo certo e trava domingo e passado", () => {
    const g = gradeDoMes(2026, 12, "2026-12-05");
    expect(g.filter((d) => !d.iso)).toHaveLength(2); // 01/12/2026 é terça
    expect(g.find((d) => d.iso === "2026-12-05")?.bloqueado).toBe(true);
    expect(g.find((d) => d.iso === "2026-12-06")?.bloqueado).toBe(true); // domingo
    expect(g.find((d) => d.iso === "2026-12-07")?.bloqueado).toBe(false);
  });
  it("a função cadastro-cliente usa o mesmo texto", () => {
    const fn = readFileSync("supabase/functions/cadastro-cliente/index.ts", "utf8");
    expect(fn).toContain("Datas de interesse (pelo formulário): ${datas.map(dm).join(\", \")}. Se alguma ficar livre, oferecer.");
    expect(fn).toContain("const DATAS_INTERESSE_MAX = 6;");
  });
});
