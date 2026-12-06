// Data de acerto nas Pendências (06/12/2026, pedido do dono): a cliente que
// está devendo diz quando vai pagar (tudo ou uma parte) e o dono anota.
// Banco: promessas_pagamento, definir_promessa_pagamento, excluir_promessa_pagamento.
// Se cumpriu é calculado aqui, pelos pagamentos lançados depois de anotar.

import { formatCurrency, formatDate } from "./format";
import { diasEntre } from "./pendencias";

export interface PromessaPagamento {
  id: string;
  client_id: string;
  data: string;
  /** Nulo = vai pagar tudo. */
  valor: number | null;
  saldo_na_hora: number;
  observacao: string | null;
  created_at: string;
}

export type SituacaoPromessa =
  | { tipo: "aguardando"; dias: number }
  | { tipo: "hoje" }
  | { tipo: "atrasada"; dias: number }
  | { tipo: "cumprida" }
  | { tipo: "parte"; pago: number };

/** Quanto ela prometeu pagar. */
export function valorPrometido(p: Pick<PromessaPagamento, "valor" | "saldo_na_hora">): number {
  return p.valor ?? p.saldo_na_hora;
}

/**
 * Situação da promessa. `pagoDesde` = pagamentos das locações dela lançados
 * depois de anotar a data. `deveAgora` = o que ela ainda deve hoje.
 */
export function situacaoPromessa(
  p: Pick<PromessaPagamento, "data" | "valor" | "saldo_na_hora">,
  pagoDesde: number,
  deveAgora: number,
  hoje: string
): SituacaoPromessa {
  const prometido = valorPrometido(p);
  if (deveAgora <= 0.005 || pagoDesde >= prometido - 0.005) return { tipo: "cumprida" };
  const dias = diasEntre(hoje, p.data);
  if (dias > 0) return pagoDesde > 0 ? { tipo: "parte", pago: pagoDesde } : { tipo: "aguardando", dias };
  if (dias === 0) return pagoDesde > 0 ? { tipo: "parte", pago: pagoDesde } : { tipo: "hoje" };
  return pagoDesde > 0 ? { tipo: "parte", pago: pagoDesde } : { tipo: "atrasada", dias: -dias };
}

/** Texto curto do selo no cartão da cliente. */
export function rotuloPromessa(
  p: Pick<PromessaPagamento, "data" | "valor" | "saldo_na_hora">,
  s: SituacaoPromessa
): { texto: string; tom: "ok" | "alerta" | "ruim" | "neutro" } {
  const quanto = p.valor == null ? "tudo" : formatCurrency(p.valor);
  const quando = formatDate(p.data);
  switch (s.tipo) {
    case "cumprida":
      return { texto: `Cumpriu o combinado (${quanto} em ${quando})`, tom: "ok" };
    case "parte":
      return { texto: `Combinou ${quanto} em ${quando} · já pagou ${formatCurrency(s.pago)}`, tom: "alerta" };
    case "hoje":
      return { texto: `Combinou pagar ${quanto} hoje`, tom: "alerta" };
    case "atrasada":
      return { texto: `Combinou ${quanto} em ${quando} · passou ${s.dias} ${s.dias === 1 ? "dia" : "dias"}`, tom: "ruim" };
    default:
      return { texto: `Vai pagar ${quanto} em ${quando}`, tom: "neutro" };
  }
}

/** Lembrete do combinado no WhatsApp (saudação já pronta, por saudacaoCurta). */
export function mensagemLembretePromessa(
  saudacao: string,
  p: Pick<PromessaPagamento, "data" | "valor" | "saldo_na_hora">,
  hoje: string
): string {
  const prometido = valorPrometido(p);
  const quando = p.data === hoje ? "hoje" : p.data > hoje ? `no dia ${formatDate(p.data)}` : `para o dia ${formatDate(p.data)}`;
  return `${saudacao} 😊\n\nPassando para lembrar do combinado: o pagamento de ${formatCurrency(prometido)} ${quando}.\n\nQuando fizer, me manda o comprovante, por favor. Obrigada! 🙏`;
}

/** Lê o valor digitado ("500", "1.250,50"); devolve null se não for número positivo. */
export function lerValorPromessa(texto: string): number | null {
  const t = texto.replace(/[^\d,.-]/g, "").trim();
  if (!t) return null;
  const milhar = /^\d{1,3}(\.\d{3})+$/.test(t);
  const n = Number(t.includes(",") || milhar ? t.replace(/\./g, "").replace(",", ".") : t);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/**
 * Carrega a data de acerto de cada cliente e quanto ela pagou depois de
 * anotar. Sem o SQL rodado, devolve faltaSql (a tela avisa e segue sem).
 */
export async function carregarPromessas(
  supabase: import("@supabase/supabase-js").SupabaseClient,
  clientIds: string[]
): Promise<{ promessas: Map<string, PromessaPagamento & { pagoDesde: number }>; faltaSql: boolean; erro: string | null }> {
  const promessas = new Map<string, PromessaPagamento & { pagoDesde: number }>();
  if (clientIds.length === 0) return { promessas, faltaSql: false, erro: null };
  const { data, error } = await supabase
    .from("promessas_pagamento")
    .select("id, client_id, data, valor, saldo_na_hora, observacao, created_at")
    .in("client_id", clientIds);
  if (error) {
    const falta = /promessas_pagamento/.test(error.message) && /(does not exist|schema cache|not find)/i.test(error.message);
    return { promessas, faltaSql: falta, erro: falta ? null : `Não consegui carregar as datas de acerto: ${error.message}` };
  }
  const lista = (data ?? []) as PromessaPagamento[];
  if (lista.length === 0) return { promessas, faltaSql: false, erro: null };
  const desde = lista.reduce((m, p) => (p.created_at < m ? p.created_at : m), lista[0].created_at);
  const { data: pags, error: erroPags } = await supabase
    .from("rental_payments")
    .select("valor, created_at, rentals!inner(client_id)")
    .eq("is_test", false)
    .gte("created_at", desde)
    .in("rentals.client_id", lista.map((p) => p.client_id));
  if (erroPags) return { promessas, faltaSql: false, erro: `Não consegui conferir os pagamentos: ${erroPags.message}` };
  for (const p of lista) {
    const pagoDesde = ((pags ?? []) as any[])
      .filter((x) => {
        const r = Array.isArray(x.rentals) ? x.rentals[0] : x.rentals;
        return r?.client_id === p.client_id && x.created_at >= p.created_at;
      })
      .reduce((s, x) => s + Number(x.valor), 0);
    promessas.set(p.client_id, {
      ...p,
      valor: p.valor == null ? null : Number(p.valor),
      saldo_na_hora: Number(p.saldo_na_hora),
      pagoDesde: Math.round(pagoDesde * 100) / 100,
    });
  }
  return { promessas, faltaSql: false, erro: null };
}
