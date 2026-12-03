// Endereços de atendimento da cliente (03/12/2026, pedido do dono; migration
// 2026-12-03-enderecos-atendimento.sql). A cliente que atende em mais de uma
// cidade (ex.: Vitória de Santo Antão e Santa Cruz do Capibaribe) tem o endereço
// principal (clients.address/city/state) e os extras (clients.enderecos_extras,
// jsonb). Cada reserva guarda onde vai ser (calendar_events.local_atendimento,
// retrato do endereço; nulo = principal). A Agenda, o Waze, o Encaixe e as
// Melhores datas usam o local da reserva.

import { normalizarCidade } from "./cidades-coordenadas";

export interface LocalAtendimento {
  endereco: string | null;
  cidade: string;
  uf: string | null;
}

export const MAX_ENDERECOS_EXTRAS = 3;

const limpo = (v: unknown, max = 200): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim().slice(0, max);
  return t || null;
};

/** Um local vindo do banco ou da tela; sem cidade não vale. Grava em maiúsculas, como o resto do cadastro. */
export function lerLocal(bruto: unknown): LocalAtendimento | null {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return null;
  const o = bruto as Record<string, unknown>;
  const cidade = limpo(o.cidade, 80);
  if (!cidade) return null;
  const uf = limpo(o.uf, 2);
  return { endereco: limpo(o.endereco)?.toUpperCase() ?? null, cidade: cidade.toUpperCase(), uf: uf ? uf.toUpperCase() : null };
}

/** Lista de extras (clients.enderecos_extras), sem vazios nem repetidos, no máximo MAX_ENDERECOS_EXTRAS. */
export function lerEnderecosExtras(bruto: unknown): LocalAtendimento[] {
  if (!Array.isArray(bruto)) return [];
  const saida: LocalAtendimento[] = [];
  for (const b of bruto) {
    const l = lerLocal(b);
    if (l && !saida.some((x) => mesmoLocal(x, l))) saida.push(l);
    if (saida.length >= MAX_ENDERECOS_EXTRAS) break;
  }
  return saida;
}

export function mesmoLocal(a: LocalAtendimento | null | undefined, b: LocalAtendimento | null | undefined): boolean {
  if (!a || !b) return false;
  const end = (x: LocalAtendimento) => (x.endereco ?? "").toUpperCase().replace(/\W+/g, "");
  return normalizarCidade(a.cidade) === normalizarCidade(b.cidade) && end(a) === end(b);
}

export interface ClienteComEnderecos {
  address?: string | null;
  city?: string | null;
  state?: string | null;
  enderecos_extras?: unknown;
}

/** Principal primeiro (se tem cidade), depois os extras que não repetem o principal. */
export function locaisDaCliente(c: ClienteComEnderecos | null | undefined): LocalAtendimento[] {
  if (!c) return [];
  const principal = lerLocal({ endereco: c.address, cidade: c.city, uf: c.state });
  const extras = lerEnderecosExtras(c.enderecos_extras).filter((x) => !mesmoLocal(x, principal));
  return principal ? [principal, ...extras] : extras;
}

/** "SANTA CRUZ DO CAPIBARIBE - PE" (com o endereço, se pedido). */
export function textoLocal(l: LocalAtendimento | null | undefined, comEndereco = false): string {
  if (!l) return "";
  const cidade = l.uf ? `${l.cidade} - ${l.uf}` : l.cidade;
  return comEndereco && l.endereco ? `${l.endereco}, ${cidade}` : cidade;
}

/**
 * A reserva tem local próprio? Então a cliente "aparece" nele: cidade, UF e
 * endereço do local por cima dos do cadastro (cartão da Agenda, Waze, Encaixe).
 */
export function comLocalDaReserva<T extends { local_atendimento?: unknown; clients?: unknown }>(linha: T): T {
  const local = lerLocal(linha.local_atendimento);
  if (!local) return linha;
  const bruto = Array.isArray(linha.clients) ? linha.clients[0] : linha.clients;
  const cli = (bruto && typeof bruto === "object" ? bruto : {}) as Record<string, unknown>;
  return { ...linha, clients: { ...cli, city: local.cidade, state: local.uf ?? cli.state ?? null, address: local.endereco ?? cli.address ?? null } };
}
