import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { alertasDaFilaPelosDados, avisosCelularDaFila, diaAtendivel, type DadosFilaAlerta } from "./fila-alertas";
import { anotacaoAvisoListaEspera, anotacaoInteresse, anotacaoOutrasDatas } from "./lista-espera";
import { anotacaoOferta } from "./fila-datas";

const a = (client_id: string, texto: string, created_at: string) => ({ client_id, texto, created_at, origem: "digitada" });
const cli = (id: string, nome: string, is_test = false) => ({ id, name: nome, display_name: null, is_test });
const vazio = (): DadosFilaAlerta => ({ anotacoes: [], reservas: [], pedidosLivres: [], clientes: [], eventos: [], bloqueios: [] });

describe("diaAtendivel", () => {
  const hoje = "2026-12-13";
  it("segue a regra da situação da data", () => {
    expect(diaAtendivel("2026-12-15", hoje, [], [])).toBe(true);
    expect(diaAtendivel("2026-12-13", hoje, [], [])).toBe(false);
    expect(diaAtendivel("2026-12-15", hoje, [], [{ data_inicio: "2026-12-14", data_fim: "2026-12-16" }])).toBe(false);
    const um = [{ date_start: "2026-12-15", date_end: null, event_type: "hipro_1" }];
    expect(diaAtendivel("2026-12-15", hoje, um, [])).toBe(true);
    const dois = [...um, { date_start: "2026-12-14", date_end: "2026-12-16", event_type: "hipro_2" }];
    expect(diaAtendivel("2026-12-15", hoje, dois, [])).toBe(false);
    // Domingo com um só livre não conta; com os dois livres conta (mesma regra da tela).
    expect(diaAtendivel("2026-12-20", hoje, [{ date_start: "2026-12-20", date_end: null, event_type: "hipro_2" }], [])).toBe(false);
    expect(diaAtendivel("2026-12-20", hoje, [], [])).toBe(true);
  });
});

describe("alertasDaFilaPelosDados", () => {
  const hoje = "2026-12-13";
  const agora = "2026-12-13T10:30:00Z";

  it("data livre sem aviso, chegando sem vaga e passou sem vaga", () => {
    const d = vazio();
    d.clientes = [cli("ana", "Ana"), cli("bia", "Bia"), cli("caio", "Caio"), cli("teste", "Teste", true)];
    d.anotacoes = [
      a("ana", "Quer alugar dia 18/12, tem interesse", "2026-12-01T12:00:00Z"),
      a("bia", "Interesse em alugar dia 16/12", "2026-12-01T12:00:00Z"),
      a("caio", "Interesse em alugar dia 05/12", "2026-11-20T12:00:00Z"),
      a("teste", "Interesse em alugar dia 18/12", "2026-11-01T12:00:00Z"),
    ];
    d.eventos = [
      { date_start: "2026-12-16", date_end: null, event_type: "hipro_1" },
      { date_start: "2026-12-16", date_end: null, event_type: "hipro_2" },
    ];
    const r = alertasDaFilaPelosDados(d, hoje, agora);
    expect(r.liberadas.map((x) => `${x.data}:${x.pessoa.clientId}`)).toEqual(["2026-12-18:ana"]);
    expect(r.chegando.map((x) => `${x.data}:${x.pessoas.map((p) => p.clientId).join(",")}`)).toEqual(["2026-12-16:bia"]);
    expect(r.passaram.map((x) => `${x.data}:${x.pessoas.map((p) => p.clientId).join(",")}`)).toEqual(["2026-12-05:caio"]);
  });

  it("oferta feita, pedido respondido livre e outras datas tiram o aviso", () => {
    const d = vazio();
    d.clientes = [cli("ana", "Ana"), cli("bia", "Bia"), cli("caio", "Caio")];
    d.anotacoes = [
      a("ana", "Interesse em alugar dia 18/12", "2026-12-01T12:00:00Z"),
      a("ana", anotacaoOferta("2026-12-18", "2026-12-13T09:00:00Z"), "2026-12-13T09:00:00Z"),
      a("bia", "Interesse em alugar dia 19/12", "2026-12-01T12:00:00Z"),
      a("caio", "Interesse em alugar dia 05/12", "2026-11-20T12:00:00Z"),
      a("caio", anotacaoOutrasDatas("2026-12-05"), "2026-12-06T12:00:00Z"),
    ];
    d.pedidosLivres = [{ client_id: "bia", datas: ["2026-12-19"], respondido_em: "2026-12-12T12:00:00Z" }];
    const r = alertasDaFilaPelosDados(d, hoje, agora);
    expect(r.liberadas).toEqual([]);
    expect(r.passaram).toEqual([]);
  });

  it("anotado pelo Anotar interesse e ainda não avisada fica de fora até avisar", () => {
    const d = vazio();
    d.clientes = [cli("ana", "Ana")];
    d.anotacoes = [a("ana", anotacaoInteresse(["2026-12-18"]), "2026-12-10T12:00:00Z")];
    expect(alertasDaFilaPelosDados(d, hoje, agora).liberadas).toEqual([]);
    d.anotacoes.push(a("ana", anotacaoAvisoListaEspera(["2026-12-18"]), "2026-12-10T12:05:00Z"));
    expect(alertasDaFilaPelosDados(d, hoje, agora).liberadas.map((x) => x.pessoa.clientId)).toEqual(["ana"]);
  });

  it("reserva marcada tira da fila", () => {
    const d = vazio();
    d.clientes = [cli("ana", "Ana")];
    d.anotacoes = [a("ana", "Interesse em alugar dia 18/12", "2026-12-01T12:00:00Z")];
    d.reservas = [{ client_id: "ana", created_at: "2026-12-05T12:00:00Z", date_start: "2026-12-20", date_end: null }];
    expect(alertasDaFilaPelosDados(d, hoje, agora).liberadas).toEqual([]);
  });
});

describe("avisosCelularDaFila", () => {
  it("um aviso por tipo, levando à fila", () => {
    const d = vazio();
    d.clientes = [cli("ana", "Ana"), cli("bia", "Bia")];
    d.anotacoes = [a("ana", "Interesse em alugar dia 18/12", "2026-12-01T12:00:00Z"), a("bia", "Interesse em alugar dia 19/12", "2026-12-01T12:00:00Z")];
    const av = avisosCelularDaFila(alertasDaFilaPelosDados(d, "2026-12-13", "2026-12-13T10:30:00Z"), "2026-12-13");
    expect(av).toHaveLength(1);
    expect(av[0].title).toBe("2 datas pedidas estão livres");
    expect(av[0].body).toContain("18/12: Ana");
    expect(av[0].url).toBe("/agenda/fila#avisos-fila");
    expect(avisosCelularDaFila({ liberadas: [], chegando: [], passaram: [] }, "2026-12-13")).toEqual([]);
  });
});

describe("cópias na função alertas", () => {
  it("são iguais às de lib (só os imports levam .ts)", () => {
    const raiz = process.cwd();
    for (const f of ["interesse-anotacoes", "fila-datas", "lista-espera", "fila-alertas"]) {
      const lib = readFileSync(join(raiz, `lib/${f}.ts`), "utf8");
      const copia = readFileSync(join(raiz, `supabase/functions/alertas/${f}.ts`), "utf8").replace(/from "(\.\/[^"]+)\.ts";/g, 'from "$1";');
      expect(copia).toBe(lib);
    }
  });
});
