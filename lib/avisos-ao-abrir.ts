// Cartões de avisos ao abrir o app (03/12/2026, pedido do dono: "não oculto no
// sininho, que apareçam de verdade para eu agir"). Regras puras, testadas em
// lib/avisos-ao-abrir.test.ts. Os avisos são os mesmos do "Precisa de você".

import type { AvisoDash } from "@/components/dashboard/PrecisaDeVoce";

export const CHAVE_ADIADOS = "harmonize-avisos-adiados";
export const CHAVE_SESSAO = "harmonize-avisos-ao-abrir";

const ORDEM = { urgente: 0, atencao: 1, info: 2 } as const;

/** "Lembrar amanhã" guarda o tipo do aviso (id) com o dia; vale só no próprio dia. */
export function lerAdiados(bruto: string | null, hoje: string): Record<string, string> {
  try {
    const obj = JSON.parse(bruto ?? "{}");
    if (!obj || typeof obj !== "object") return {};
    return Object.fromEntries(Object.entries(obj).filter(([, v]) => v === hoje)) as Record<string, string>;
  } catch {
    return {};
  }
}

/** Avisos que viram cartão: fora os adiados hoje, urgentes primeiro. */
export function avisosParaCartoes(avisos: AvisoDash[], adiados: Record<string, string>): AvisoDash[] {
  return avisos.filter((a) => !adiados[a.id]).sort((a, b) => ORDEM[a.nivel] - ORDEM[b.nivel]);
}

/**
 * Abre os cartões? Só na primeira tela da sessão, fora do Pessoal, do
 * Planejador em tela cheia, das telas abertas por link de ação (aviso do
 * celular, atalho do ícone: o dono já está agindo) e da própria tela de avisos.
 */
export function deveAbrirCartoes(caminho: string, busca: string): boolean {
  if (caminho.startsWith("/pessoal") || caminho.startsWith("/avisos")) return false;
  if (/^\/planejador\/(?!acessos)/.test(caminho)) return false;
  const p = new URLSearchParams(busca);
  for (const chave of ["acao", "evento", "confirmar", "lancamento", "fila", "auto", "importar", "cliente", "texto"]) {
    if (p.has(chave)) return false;
  }
  return true;
}
