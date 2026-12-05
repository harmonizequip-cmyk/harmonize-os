// Encaixe de datas livres (pedido do dono, 23/10/2026): dia livre (os dois
// HIPROs sem evento e sem bloqueio, fora domingo) que tem atendimento no dia
// anterior ou no seguinte vira oportunidade; a cidade das clientes desses
// atendimentos diz onde o Eder vai estar, e entram as clientes e leads até
// RAIO_KM dali, sem reserva marcada. Ordem: quem já está na hora de conversar,
// depois a prioridade do Relacionamento, depois a distância.

import { coordenadasDaCidade, distanciaKm, normalizarCidade, type MapaCidades } from "./cidades-coordenadas";
import { diasDoPeriodo, somarDias } from "./period";
import type { PessoaClassificada } from "./relacionamento";
import { renderizarModelo, type ModelosMensagem } from "./mensagens-modelos";
import { variaveisDaPessoa } from "./saudacao";
import type { InteresseAnotado } from "./interesse-anotacoes";

export const RAIO_KM = 150;
export const DIAS_A_FRENTE = 30;

export interface EventoComCidade {
  data: string;
  ate: string | null;
  cidade: string | null;
}

export interface Ancora {
  dia: string;
  cidade: string;
}

export interface Candidata {
  pessoa: PessoaClassificada;
  /** Nulo quando ela entrou só por ter pedido a data (sem cidade conhecida ou sem atendimento ao redor). */
  km: number | null;
  /** Cidade de referência (onde ele vai estar) mais perto dela; vazio quando `km` é nulo. */
  perto: string;
  /** Interesse anotado (anotação que fala de data ou de vontade de alugar). */
  interesse?: InteresseAnotado;
  /** Uma anotação dela pede exatamente esta data. */
  pediuData?: boolean;
  /** Cidade dela usada na conta (a principal ou uma das extras, a mais perto). */
  cidadeDela?: string | null;
}

export interface Oportunidade {
  data: string;
  ancoras: Ancora[];
  candidatas: Candidata[];
  /** "atendimento": colada a um atendimento; "base": dia sem atendimento perto, medido da cidade base; "pedido": só quem pediu a data. */
  origem?: "atendimento" | "base" | "pedido";
  /** Preenchido quando só um HIPRO está livre no dia (o outro tem atendimento). */
  hiproLivre?: "hipro_1" | "hipro_2";
}

/** Dias ocupados por aparelho, para achar o dia em que só um HIPRO está livre. */
export interface OcupacaoPorHipro {
  hipro_1: Set<string>;
  hipro_2: Set<string>;
  /** Dias com bloqueio (qualquer aparelho: conta como os dois ocupados). */
  bloqueados: Set<string>;
}

function cobre(e: EventoComCidade, dia: string) {
  return e.data <= dia && (e.ate && e.ate > e.data ? e.ate : e.data) >= dia;
}

/**
 * Atendimentos do dia anterior e do seguinte (nesta ordem), com a cidade da
 * cliente como está no cadastro (pode vir nula). Base de `ancorasDoDia` e das
 * Melhores datas (lib/datas-logistica.ts), que também precisa saber de
 * atendimento sem cidade ou com cidade fora do mapa.
 */
export function vizinhosDoDia(dia: string, eventos: EventoComCidade[]): { dia: string; cidade: string | null }[] {
  const lista: { dia: string; cidade: string | null }[] = [];
  for (const vizinho of [somarDias(dia, -1), somarDias(dia, 1)]) {
    for (const e of eventos) if (cobre(e, vizinho)) lista.push({ dia: vizinho, cidade: e.cidade });
  }
  return lista;
}

/**
 * Onde ele vai estar no dia anterior e no seguinte (cidades com posição
 * conhecida). `mapa` = cidades do banco; sem ele, a lista fixa de sempre.
 */
export function ancorasDoDia(dia: string, eventos: EventoComCidade[], mapa?: Readonly<MapaCidades>): Ancora[] {
  const vistas = new Set<string>();
  const ancoras: Ancora[] = [];
  for (const v of vizinhosDoDia(dia, eventos)) {
    if (!v.cidade || !coordenadasDaCidade(v.cidade, mapa)) continue;
    const chave = normalizarCidade(v.cidade);
    if (vistas.has(chave)) continue;
    vistas.add(chave);
    ancoras.push({ dia: v.dia, cidade: v.cidade.trim() });
  }
  return ancoras;
}

/** Dia livre para o encaixe: depois de hoje, sem HIPRO marcado nem bloqueio, fora domingo. */
export function ehDiaLivre(dia: string, hoje: string, ocupados: Set<string>): boolean {
  return dia > hoje && !ocupados.has(dia) && new Date(`${dia}T12:00:00`).getDay() !== 0;
}

/**
 * Linhas cruas da agenda (calendar_events com clients(city), já sem cancelada e
 * sem teste) e dos bloqueios em: dias ocupados (HIPRO marcado ou bloqueado) e
 * atendimentos com a cidade da cliente. Eventos que terminam antes de `de` ficam fora.
 */
export function agendaDoEncaixe(
  eventos: { date_start: string; date_end: string | null; event_type: string | null; clients?: unknown }[],
  bloqueios: { data_inicio: string; data_fim: string }[],
  de: string
): { ocupados: Set<string>; comCidade: EventoComCidade[]; porHipro: OcupacaoPorHipro } {
  const ocupados = new Set<string>();
  const comCidade: EventoComCidade[] = [];
  const porHipro: OcupacaoPorHipro = { hipro_1: new Set(), hipro_2: new Set(), bloqueados: new Set() };
  for (const e of eventos) {
    const fim = e.date_end ?? e.date_start;
    if (fim < de) continue;
    if (e.event_type === "hipro_1" || e.event_type === "hipro_2")
      for (const d of diasDoPeriodo(e.date_start, fim)) {
        ocupados.add(d);
        porHipro[e.event_type].add(d);
      }
    const cli = (Array.isArray(e.clients) ? e.clients[0] : e.clients) as { city?: string | null } | null | undefined;
    comCidade.push({ data: e.date_start, ate: e.date_end, cidade: cli?.city ?? null });
  }
  for (const b of bloqueios)
    for (const d of diasDoPeriodo(b.data_inicio, b.data_fim, 400)) {
      ocupados.add(d);
      porHipro.bloqueados.add(d);
    }
  return { ocupados, comCidade, porHipro };
}

export function candidatasPerto(
  ancoras: Ancora[],
  pessoas: PessoaClassificada[],
  raioKm = RAIO_KM,
  mapa?: Readonly<MapaCidades>,
  interesses?: ReadonlyMap<string, InteresseAnotado>
): Candidata[] {
  const pontos = ancoras.flatMap((a) => {
    const c = coordenadasDaCidade(a.cidade, mapa);
    return c ? [{ a, c }] : [];
  });
  const lista: Candidata[] = [];
  for (const p of pessoas) {
    if (p.proximaReserva || p.stage === "desqualificado") continue;
    // Cliente que atende em mais de uma cidade: vale a mais perto de onde ele vai estar.
    let melhor: Candidata | null = null;
    for (const cidadeDela of [p.cidade, ...(p.cidadesExtras ?? [])]) {
      const c = coordenadasDaCidade(cidadeDela, mapa);
      if (!c) continue;
      for (const { a, c: ca } of pontos) {
        const km = distanciaKm(c, ca);
        if (km <= raioKm && (!melhor || km < (melhor.km ?? Infinity))) melhor = { pessoa: p, km, perto: a.cidade, cidadeDela };
      }
    }
    if (melhor) {
      const interesse = interesses?.get(p.id);
      lista.push(interesse ? { ...melhor, interesse } : melhor);
    }
  }
  return lista.sort(
    (x, y) =>
      Number(!!y.interesse) - Number(!!x.interesse) ||
      Number(y.pessoa.devida) - Number(x.pessoa.devida) ||
      y.pessoa.prioridade - x.pessoa.prioridade ||
      (x.km ?? 0) - (y.km ?? 0)
  );
}

/** Dia com só um HIPRO livre (o outro com atendimento), sem bloqueio, depois de hoje e fora domingo. */
export function hiproLivreNoDia(dia: string, hoje: string, porHipro: OcupacaoPorHipro): "hipro_1" | "hipro_2" | null {
  if (dia <= hoje || new Date(`${dia}T12:00:00`).getDay() === 0 || porHipro.bloqueados.has(dia)) return null;
  const h1 = porHipro.hipro_1.has(dia);
  const h2 = porHipro.hipro_2.has(dia);
  if (h1 === h2) return null;
  return h1 ? "hipro_2" : "hipro_1";
}

/** Quem pediu exatamente esta data numa anotação (sem reserva nesse dia, fora desqualificado). */
export function pediramADataNoDia(dia: string, pessoas: PessoaClassificada[], interesses?: ReadonlyMap<string, InteresseAnotado>): PessoaClassificada[] {
  if (!interesses) return [];
  return pessoas.filter((p) => p.stage !== "desqualificado" && p.proximaReserva !== dia && interesses.get(p.id)?.datas.includes(dia));
}

/**
 * Oportunidades a partir de amanhã até `diasAFrente`. `ocupados` são os dias
 * com HIPRO marcado ou bloqueado; `somenteDia` restringe a uma data.
 */
export function oportunidadesDeEncaixe(params: {
  hoje: string;
  ocupados: Set<string>;
  eventos: EventoComCidade[];
  pessoas: PessoaClassificada[];
  somenteDia?: string | null;
  diasAFrente?: number;
  raioKm?: number;
  /** Cidades do banco (cidades_coordenadas); sem ele, a lista fixa de sempre. */
  mapa?: Readonly<MapaCidades>;
  /**
   * Cidade base do dono (Configurações > Agenda). Com ela, o dia livre sem
   * atendimento ao redor também entra, medido a partir dela (origem "base").
   */
  cidadeBase?: string | null;
  /** Interesse anotado por pessoa: quem pediu a data vem primeiro, mesmo longe. */
  interesses?: ReadonlyMap<string, InteresseAnotado>;
  /**
   * Ocupação por aparelho. Com ela, o dia com só um HIPRO livre também entra:
   * sempre no `somenteDia` (veio de um cancelamento) e, na lista geral, só
   * quando alguém pediu aquela data numa anotação.
   */
  porHipro?: OcupacaoPorHipro;
}): Oportunidade[] {
  const { hoje, ocupados, eventos, pessoas, somenteDia, diasAFrente = DIAS_A_FRENTE, raioKm = RAIO_KM, mapa, interesses, porHipro } = params;
  const base = params.cidadeBase?.trim() && coordenadasDaCidade(params.cidadeBase, mapa) ? params.cidadeBase.trim() : null;
  const dias: string[] = [];
  if (somenteDia) dias.push(somenteDia);
  else for (let i = 1; i <= diasAFrente; i++) dias.push(somarDias(hoje, i));
  const lista: Oportunidade[] = [];
  for (const dia of dias) {
    const pediram = pediramADataNoDia(dia, pessoas, interesses);
    let hiproLivre: Oportunidade["hiproLivre"];
    if (!ehDiaLivre(dia, hoje, ocupados)) {
      const um = porHipro ? hiproLivreNoDia(dia, hoje, porHipro) : null;
      if (!um || (dia !== somenteDia && pediram.length === 0)) continue;
      hiproLivre = um;
    }
    let ancoras = ancorasDoDia(dia, eventos, mapa);
    let origem: Oportunidade["origem"] = "atendimento";
    if (ancoras.length === 0) {
      if (base) {
        ancoras = [{ dia, cidade: base }];
        origem = "base";
      } else if (pediram.length > 0) origem = "pedido";
      else continue;
    }
    const pertoDela = candidatasPerto(ancoras, pessoas, raioKm, mapa, interesses);
    const idsPediram = new Set(pediram.map((p) => p.id));
    // Quem pediu a data vem primeiro, com a distância quando dá para medir (sem limite de raio).
    const pedidas: Candidata[] = pediram.map((p) => {
      const medida = pertoDela.find((c) => c.pessoa.id === p.id) ?? candidatasPerto(ancoras, [{ ...p, proximaReserva: null }], Infinity, mapa)[0];
      return { pessoa: p, km: medida?.km ?? null, perto: medida?.perto ?? "", cidadeDela: medida?.cidadeDela, interesse: interesses!.get(p.id), pediuData: true };
    });
    const candidatas = [...pedidas, ...pertoDela.filter((c) => !idsPediram.has(c.pessoa.id))];
    if (candidatas.length > 0) lista.push({ data: dia, ancoras, candidatas, origem, ...(hiproLivre ? { hiproLivre } : {}) });
  }
  return lista;
}

/** Dias livres (depois de hoje, até `diasAFrente`) sem atendimento com cidade conhecida no dia anterior nem no seguinte. */
export function diasLivresSemAtendimentoPerto(params: {
  hoje: string;
  ocupados: Set<string>;
  eventos: EventoComCidade[];
  diasAFrente?: number;
  mapa?: Readonly<MapaCidades>;
}): string[] {
  const { hoje, ocupados, eventos, diasAFrente = DIAS_A_FRENTE, mapa } = params;
  const dias: string[] = [];
  for (let i = 1; i <= diasAFrente; i++) {
    const dia = somarDias(hoje, i);
    if (ehDiaLivre(dia, hoje, ocupados) && ancorasDoDia(dia, eventos, mapa).length === 0) dias.push(dia);
  }
  return dias;
}

/**
 * Mensagem pronta para oferecer a data (tratamento e primeiro nome, como as
 * outras). Texto editável em Configurações > Mensagens (`modelos`).
 */
export function mensagemEncaixe(
  p: { nome: string; treatment: string | null; displayName: string | null },
  data: string,
  cidade: string,
  saudacao: (x: { name?: string | null; treatment?: string | null; displayName?: string | null }) => string,
  modelos?: Partial<ModelosMensagem> | null
): string {
  const d = new Date(`${data}T12:00:00`);
  const dia = d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  const semana = d.toLocaleDateString("pt-BR", { weekday: "long" });
  const pessoa = { name: p.nome, treatment: p.treatment, displayName: p.displayName };
  return renderizarModelo(
    "encaixe",
    { saudacao: saudacao(pessoa), nome: variaveisDaPessoa(pessoa).nome, data: dia, dia_semana: semana, cidade },
    modelos
  );
}
