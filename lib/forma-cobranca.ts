// Forma de cobrança combinada com cada cliente (pedido do dono, 06/12/2026).
// Fica no cadastro (clients.cobranca, jsonb) e a calculadora já abre com ela:
// qual tabela (normal, antiga, disparo livre por hora ou custo negociado por
// disparo), desconto fixo em % sobre os disparos, como fica o aluguel da tabela
// antiga e adicionais fixos em R$. Exemplo do dono: Dr. Eduardo = tabela antiga,
// 15% de desconto nos disparos e 1 aluguel de R$ 497 sempre (mesmo acima de
// 80.000 disparos, quando a tabela antiga isentaria).
//
// clients.tabela_antiga continua valendo (contrato, assistente, telas antigas):
// a tela grava tabela_antiga = (tabela === "antiga") junto.

import { calcularLocacao, pacoteHora, TABELA_ANTIGA, type PricingConfig } from "./rental-pricing";

export type TabelaCobranca = "normal" | "antiga" | "hora" | "negociado";
export type AluguelCobranca = "tabela" | "sempre" | "nenhum";

export interface AdicionalFixo {
  nome: string;
  valor: number;
}

export interface FormaCobranca {
  tabela: TabelaCobranca;
  /** Custo por disparo combinado (tabela "negociado"). */
  custoDisparo?: number | null;
  /** Pacote de horas já escolhido (tabela "hora"). */
  pacoteHoras?: number | null;
  /** Desconto fixo em % sobre o valor dos disparos (nunca sobre aluguel ou adicionais). */
  descontoPct?: number | null;
  /** Só na tabela antiga: aluguel pela regra da tabela, sempre 1 vez, ou nunca. */
  aluguel?: AluguelCobranca;
  adicionais?: AdicionalFixo[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const TABELAS: TabelaCobranca[] = ["normal", "antiga", "hora", "negociado"];
export const MAX_ADICIONAIS = 5;

export const ROTULO_TABELA: Record<TabelaCobranca, string> = {
  normal: "Tabela normal",
  antiga: "Tabela antiga",
  hora: "Disparo livre por hora",
  negociado: "Custo por disparo combinado",
};

export const ROTULO_ALUGUEL: Record<AluguelCobranca, string> = {
  tabela: "Pela regra da tabela (isento acima de 80.000)",
  sempre: "Sempre 1 aluguel",
  nenhum: "Sem aluguel",
};

/** Lê o jsonb do banco (ou o que vier) e devolve uma forma válida, ou null se não houver nada combinado. */
export function lerFormaCobranca(bruto: unknown, tabelaAntiga = false): FormaCobranca | null {
  const o = bruto && typeof bruto === "object" && !Array.isArray(bruto) ? (bruto as Record<string, unknown>) : {};
  const tabela: TabelaCobranca = TABELAS.includes(o.tabela as TabelaCobranca)
    ? (o.tabela as TabelaCobranca)
    : tabelaAntiga
      ? "antiga"
      : "normal";
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() ? Number(v) : NaN);
  const custo = num(o.custoDisparo);
  const pacote = num(o.pacoteHoras);
  const desc = num(o.descontoPct);
  const aluguel: AluguelCobranca = o.aluguel === "sempre" || o.aluguel === "nenhum" ? o.aluguel : "tabela";
  const adicionais = (Array.isArray(o.adicionais) ? o.adicionais : [])
    .map((a) => {
      const x = (a ?? {}) as Record<string, unknown>;
      return { nome: String(x.nome ?? "").trim().slice(0, 60), valor: r2(num(x.valor)) };
    })
    .filter((a) => a.nome && a.valor > 0)
    .slice(0, MAX_ADICIONAIS);
  const forma: FormaCobranca = {
    tabela,
    custoDisparo: tabela === "negociado" && custo > 0 && custo < 10 ? Math.round(custo * 10000) / 10000 : null,
    pacoteHoras: tabela === "hora" && pacoteHora(pacote) ? pacote : null,
    descontoPct: desc > 0 && desc <= 100 ? Math.round(desc * 100) / 100 : null,
    aluguel: tabela === "antiga" ? aluguel : "tabela",
    adicionais,
  };
  return temAlgoCombinado(forma) ? forma : null;
}

export function temAlgoCombinado(f: FormaCobranca): boolean {
  return (
    f.tabela !== "normal" ||
    !!f.descontoPct ||
    (f.adicionais?.length ?? 0) > 0
  );
}

/** O que vai para o banco (clients.cobranca): null quando é a tabela normal sem nada combinado. */
export function paraGravar(f: FormaCobranca): Record<string, unknown> | null {
  if (!temAlgoCombinado(f)) return null;
  const out: Record<string, unknown> = { tabela: f.tabela };
  if (f.tabela === "negociado" && f.custoDisparo) out.custoDisparo = f.custoDisparo;
  if (f.tabela === "hora" && f.pacoteHoras) out.pacoteHoras = f.pacoteHoras;
  if (f.descontoPct) out.descontoPct = f.descontoPct;
  if (f.tabela === "antiga" && f.aluguel && f.aluguel !== "tabela") out.aluguel = f.aluguel;
  if (f.adicionais?.length) out.adicionais = f.adicionais;
  return out;
}

/** Problema que impede salvar, ou null. */
export function problemaFormaCobranca(f: FormaCobranca): string | null {
  if (f.tabela === "negociado" && !(f.custoDisparo && f.custoDisparo > 0)) return "Informe o custo por disparo combinado.";
  if (f.descontoPct != null && (f.descontoPct <= 0 || f.descontoPct > 100)) return "O desconto precisa ficar entre 0 e 100%.";
  if ((f.adicionais ?? []).some((a) => !a.nome.trim() || !(a.valor > 0))) return "Cada adicional precisa de nome e valor.";
  return null;
}

/** Aluguel da tabela antiga conforme o combinado (a regra da tabela isenta acima de 80.000). */
export function aluguelCombinado(aluguelDaTabela: number, modo: AluguelCobranca | undefined): number {
  if (modo === "sempre") return TABELA_ANTIGA.aluguel;
  if (modo === "nenhum") return 0;
  return aluguelDaTabela;
}

const moeda = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).replace(/ /g, " ");

/** "Tabela antiga · 15% nos disparos · sempre 1 aluguel · + Taxa X R$ 100,00". */
export function resumoFormaCobranca(f: FormaCobranca): string {
  const partes: string[] = [ROTULO_TABELA[f.tabela]];
  if (f.tabela === "negociado" && f.custoDisparo) partes[0] += ` (R$ ${f.custoDisparo.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 4 })} por disparo)`;
  if (f.tabela === "hora" && f.pacoteHoras) partes[0] += ` (pacote de ${f.pacoteHoras} h)`;
  if (f.descontoPct) partes.push(`${String(f.descontoPct).replace(".", ",")}% de desconto nos disparos`);
  if (f.tabela === "antiga" && f.aluguel === "sempre") partes.push(`sempre 1 aluguel de ${moeda(TABELA_ANTIGA.aluguel)}`);
  if (f.tabela === "antiga" && f.aluguel === "nenhum") partes.push("sem aluguel");
  for (const a of f.adicionais ?? []) partes.push(`+ ${a.nome} ${moeda(a.valor)}`);
  return partes.join(" · ");
}

export interface ContaCombinada {
  disparos: number;
  desconto: number;
  aluguel: number;
  adicionais: number;
  total: number;
}

/**
 * Valor sugerido de uma locação pelo combinado (sem deslocamento nem taxa).
 * Disparo livre por hora não tem como sair só dos disparos: devolve null.
 */
export function valorPelaFormaCobranca(shots: number, cfg: PricingConfig, f: FormaCobranca | null): ContaCombinada | null {
  if (!(shots > 0)) return null;
  const forma = f ?? { tabela: "normal" as const };
  if (forma.tabela === "hora") return null;
  let disparos: number;
  let aluguel = 0;
  if (forma.tabela === "negociado" && forma.custoDisparo) {
    disparos = r2(shots * forma.custoDisparo);
  } else {
    const p = calcularLocacao(shots, cfg, forma.tabela === "antiga");
    disparos = p.totalValue;
    if (p.antiga) aluguel = aluguelCombinado(p.antiga.aluguel, forma.aluguel);
  }
  const desconto = forma.descontoPct ? r2(disparos * (forma.descontoPct / 100)) : 0;
  const adicionais = r2((forma.adicionais ?? []).reduce((s, a) => s + a.valor, 0));
  return { disparos, desconto, aluguel, adicionais, total: r2(disparos - desconto + aluguel + adicionais) };
}


// ---- Rascunho da tela (campos como texto) ----

export interface RascunhoCobranca {
  tabela: TabelaCobranca;
  custo: string;
  pacoteHoras: number | null;
  desconto: string;
  aluguel: AluguelCobranca;
  adicionais: { nome: string; valor: string }[];
}

const paraCampo = (n: number | null | undefined) => (n != null ? String(n).replace(".", ",") : "");
const doCampo = (t: string): number | null => {
  const s = t.trim().replace(/\s/g, "").replace(/^R\$/, "");
  if (!s) return null;
  const n = s.includes(",") ? Number(s.replace(/\./g, "").replace(",", ".")) : Number(s);
  return Number.isFinite(n) ? n : NaN;
};

export function rascunhoDe(f: FormaCobranca | null): RascunhoCobranca {
  return {
    tabela: f?.tabela ?? "normal",
    custo: paraCampo(f?.custoDisparo),
    pacoteHoras: f?.pacoteHoras ?? null,
    desconto: paraCampo(f?.descontoPct),
    aluguel: f?.aluguel ?? "tabela",
    adicionais: (f?.adicionais ?? []).map((a) => ({ nome: a.nome, valor: paraCampo(a.valor) })),
  };
}

/** Converte o rascunho: forma pronta para gravar, ou o erro a mostrar. */
export function formaDoRascunho(r: RascunhoCobranca): { forma: FormaCobranca; erro: null } | { forma: null; erro: string } {
  const custo = doCampo(r.custo);
  const desconto = doCampo(r.desconto);
  if (r.tabela === "negociado" && !(custo != null && custo > 0 && custo < 10)) return { forma: null, erro: "Informe o custo por disparo combinado (ex.: 0,065)." };
  if (desconto != null && !(desconto > 0 && desconto <= 100)) return { forma: null, erro: "O desconto combinado precisa ficar entre 0 e 100%." };
  const adicionais: AdicionalFixo[] = [];
  for (const a of r.adicionais) {
    const v = doCampo(a.valor);
    if (!a.nome.trim() && v == null) continue;
    if (!a.nome.trim() || !(v != null && v > 0)) return { forma: null, erro: "Cada adicional fixo precisa de nome e valor." };
    adicionais.push({ nome: a.nome.trim().slice(0, 60), valor: Math.round(v * 100) / 100 });
  }
  const forma: FormaCobranca = {
    tabela: r.tabela,
    custoDisparo: r.tabela === "negociado" ? Math.round((custo as number) * 10000) / 10000 : null,
    pacoteHoras: r.tabela === "hora" && r.pacoteHoras && pacoteHora(r.pacoteHoras) ? r.pacoteHoras : null,
    descontoPct: desconto != null ? Math.round(desconto * 100) / 100 : null,
    aluguel: r.tabela === "antiga" ? r.aluguel : "tabela",
    adicionais: adicionais.slice(0, MAX_ADICIONAIS),
  };
  return { forma, erro: null };
}
