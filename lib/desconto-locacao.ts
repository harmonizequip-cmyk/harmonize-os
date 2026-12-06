// Desconto depois de finalizar a locação (06/12/2026, pedido do dono: a
// locação já tinha os disparos fechados, faltava um restante e ele precisava
// dar um desconto). O desconto baixa o valor da locação (calculated_value por
// update_rental) e fica escrito nas observações; o saldo e o "pago" são
// recalculados pelo banco. Nunca pode passar do que falta nem deixar o valor
// abaixo do que já entrou (pagamentos + taxa de reserva paga).

import { valorParaNumero } from "./valor";

export type TipoDesconto = "reais" | "porcento";

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Maior desconto possível: o que falta, sem o valor ficar abaixo do recebido. */
export function descontoMaximo(valor: number, recebido: number, saldo: number): number {
  return Math.max(0, r2(Math.min(saldo, valor - recebido)));
}

/** Lê o campo e devolve o desconto em reais (% sobre o valor da locação). Null se inválido. */
export function lerDesconto(texto: string, tipo: TipoDesconto, valor: number): number | null {
  const n = valorParaNumero(texto);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (tipo === "porcento") {
    if (n > 100) return null;
    return r2((valor * n) / 100);
  }
  return r2(n);
}

const moeda = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).replace(/ /g, " ");

/** Linha que vai para as observações da locação. */
export function linhaDoDesconto(desconto: number, valorAntes: number, dataBr: string, motivo: string, porcento?: number | null): string {
  const pct = porcento ? ` (${String(porcento).replace(".", ",")}%)` : "";
  const m = motivo.trim();
  return `Desconto de ${moeda(desconto)}${pct} dado em ${dataBr}, depois de finalizada: valor ${moeda(valorAntes)} passou a ${moeda(r2(valorAntes - desconto))}.${m ? ` Motivo: ${m}` : ""}`;
}

export function notasComDesconto(notas: string | null, linha: string): string {
  const atual = (notas ?? "").trim();
  return atual ? `${atual}\n${linha}` : linha;
}
