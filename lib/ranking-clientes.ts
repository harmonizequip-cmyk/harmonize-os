// Ranking das clientes e quem está há mais tempo sem alugar (Cérebro, pedido do
// dono em 07/12/2026). Sem IA: só o histórico de locações de HIPRO.
//
// Nota de 0 a 100, olhando os últimos 12 meses:
//   Lucro (35)          lucro líquido das locações, comparado com as outras clientes
//   Frequência (25)     quantas locações, comparado com as outras
//   Recência (15)       15 com até 30 dias sem alugar, caindo até 0 em 365 dias
//   Pagamento (15)      dias médios até quitar (até 3 dias = 15, 30 ou mais = 0);
//                       saldo em aberto há 15 dias ou mais zera
//   Confiança (10)      cada cancelamento ou falta no ano tira 4
// Melhores: as 10 maiores notas. Piores: as 10 menores entre quem alugou nos
// últimos 18 meses (quem sumiu há mais tempo está na lista "sem alugar").

export interface LocacaoRanking {
  client_id: string;
  event_date: string;
  pago_em: string | null;
  lucro: number;
  faturado: number;
  saldo: number;
}

export interface CancelamentoRanking {
  client_id: string;
  date_start: string;
}

export interface Motivo {
  texto: string;
  bom: boolean;
}

export interface ClienteRanking {
  client_id: string;
  nota: number;
  partes: { lucro: number; frequencia: number; recencia: number; pagamento: number; confianca: number };
  locacoes12m: number;
  locacoesTotal: number;
  lucro12m: number;
  faturado12m: number;
  faturadoTotal: number;
  ultima: string;
  diasSemAlugar: number;
  /** Intervalo médio entre as locações dela (dias); null com uma locação só. */
  ritmo: number | null;
  /** Dias além do ritmo dela (positivo = atrasada). */
  passouDoRitmo: number | null;
  diasParaPagar: number | null;
  saldoAberto: number;
  diasSaldoAberto: number | null;
  cancelamentos12m: number;
  temReserva: boolean;
  motivos: Motivo[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

function dias(a: string, b: string): number {
  return Math.round((Date.parse(`${b.slice(0, 10)}T12:00:00Z`) - Date.parse(`${a.slice(0, 10)}T12:00:00Z`)) / 86_400_000);
}

function menosDias(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/** Posição de v entre os valores (0 = menor, 1 = maior); empate fica no meio. */
function percentil(v: number, todos: number[]): number {
  if (todos.length <= 1) return 1;
  const menores = todos.filter((x) => x < v).length;
  const iguais = todos.filter((x) => x === v).length;
  return (menores + (iguais - 1) / 2) / (todos.length - 1);
}

const moeda = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 }).replace(/\u00a0/g, " ");

export function rankingDasClientes(
  locacoes: LocacaoRanking[],
  cancelamentos: CancelamentoRanking[],
  comReserva: Set<string>,
  hoje: string
): ClienteRanking[] {
  const ano = menosDias(hoje, 365);
  const porCliente = new Map<string, LocacaoRanking[]>();
  for (const l of locacoes) {
    if (!l.client_id || l.event_date > hoje) continue;
    const lista = porCliente.get(l.client_id) ?? [];
    lista.push(l);
    porCliente.set(l.client_id, lista);
  }
  const base = Array.from(porCliente.entries()).map(([id, ls]) => {
    ls.sort((a, b) => a.event_date.localeCompare(b.event_date));
    const doAno = ls.filter((l) => l.event_date >= ano);
    const pagas = ls.filter((l) => l.pago_em).map((l) => Math.max(0, dias(l.event_date, l.pago_em as string)));
    const abertas = ls.filter((l) => l.saldo > 0.5);
    const ultima = ls[ls.length - 1].event_date;
    const ritmo = ls.length > 1 ? Math.round(dias(ls[0].event_date, ultima) / (ls.length - 1)) : null;
    const diasSemAlugar = dias(ultima, hoje);
    return {
      client_id: id,
      locacoes12m: doAno.length,
      locacoesTotal: ls.length,
      lucro12m: r2(doAno.reduce((s, l) => s + l.lucro, 0)),
      faturado12m: r2(doAno.reduce((s, l) => s + l.faturado, 0)),
      faturadoTotal: r2(ls.reduce((s, l) => s + l.faturado, 0)),
      ultima,
      diasSemAlugar,
      ritmo,
      passouDoRitmo: ritmo ? diasSemAlugar - ritmo : null,
      diasParaPagar: pagas.length ? Math.round(pagas.reduce((s, d) => s + d, 0) / pagas.length) : null,
      saldoAberto: r2(abertas.reduce((s, l) => s + l.saldo, 0)),
      diasSaldoAberto: abertas.length ? dias(abertas[0].event_date, hoje) : null,
      cancelamentos12m: cancelamentos.filter((c) => c.client_id === id && c.date_start >= ano && c.date_start <= hoje).length,
      temReserva: comReserva.has(id),
    };
  });
  const lucros = base.map((b) => b.lucro12m);
  const freqs = base.map((b) => b.locacoes12m);
  return base.map((b) => {
    const lucro = b.locacoes12m ? 35 * percentil(b.lucro12m, lucros) : 0;
    const frequencia = b.locacoes12m ? 25 * percentil(b.locacoes12m, freqs) : 0;
    const recencia = b.temReserva ? 15 : 15 * Math.max(0, Math.min(1, (365 - b.diasSemAlugar) / (365 - 30)));
    let pagamento = b.diasParaPagar === null ? 10 : 15 * Math.max(0, Math.min(1, (30 - b.diasParaPagar) / (30 - 3)));
    if (b.diasSaldoAberto !== null && b.diasSaldoAberto >= 15) pagamento = 0;
    const confianca = Math.max(0, 10 - 4 * b.cancelamentos12m);
    const partes = {
      lucro: Math.round(lucro),
      frequencia: Math.round(frequencia),
      recencia: Math.round(recencia),
      pagamento: Math.round(pagamento),
      confianca: Math.round(confianca),
    };
    const nota = Math.round(lucro + frequencia + recencia + pagamento + confianca);
    return { ...b, nota, partes, motivos: motivosDe({ ...b, partes }) };
  });
}

function motivosDe(c: Omit<ClienteRanking, "nota" | "motivos">): Motivo[] {
  const m: Motivo[] = [];
  if (c.locacoes12m) m.push({ texto: `${c.locacoes12m} ${c.locacoes12m === 1 ? "locação" : "locações"} em 12 meses, lucro ${moeda(c.lucro12m)}`, bom: c.partes.lucro + c.partes.frequencia >= 30 });
  else m.push({ texto: "Nenhuma locação nos últimos 12 meses", bom: false });
  if (c.temReserva) m.push({ texto: "Tem reserva marcada", bom: true });
  else m.push({ texto: `${c.diasSemAlugar} dias sem alugar${c.ritmo ? ` (o ritmo dela é ${c.ritmo} dias)` : ""}`, bom: c.diasSemAlugar <= 45 });
  if (c.diasSaldoAberto !== null && c.diasSaldoAberto >= 15) m.push({ texto: `Deve ${moeda(c.saldoAberto)} há ${c.diasSaldoAberto} dias`, bom: false });
  else if (c.diasParaPagar !== null) m.push({ texto: c.diasParaPagar <= 3 ? "Paga em dia" : `Leva ${c.diasParaPagar} dias para pagar`, bom: c.diasParaPagar <= 7 });
  if (c.cancelamentos12m) m.push({ texto: `${c.cancelamentos12m} ${c.cancelamentos12m === 1 ? "cancelamento ou falta" : "cancelamentos ou faltas"} no ano`, bom: false });
  return m;
}

export function melhores<T extends ClienteRanking>(lista: T[], n = 10): T[] {
  return [...lista].sort((a, b) => b.nota - a.nota || b.faturadoTotal - a.faturadoTotal).slice(0, n);
}

/** As menores notas entre quem alugou nos últimos 18 meses. */
export function piores<T extends ClienteRanking>(lista: T[], n = 10): T[] {
  return lista
    .filter((c) => c.diasSemAlugar <= 548)
    .sort((a, b) => a.nota - b.nota || a.faturadoTotal - b.faturadoTotal)
    .slice(0, n);
}

export type OrdemSemAlugar = "dias" | "ritmo";

/** Quem não tem reserva marcada, de quem está há mais tempo sem alugar (ou mais atrasada no próprio ritmo). */
export function semAlugar<T extends ClienteRanking>(lista: T[], ordem: OrdemSemAlugar = "dias"): T[] {
  const sem = lista.filter((c) => !c.temReserva);
  if (ordem === "ritmo") {
    return sem
      .filter((c) => c.passouDoRitmo !== null && c.passouDoRitmo > 0)
      .sort((a, b) => (b.passouDoRitmo ?? 0) - (a.passouDoRitmo ?? 0));
  }
  return sem.sort((a, b) => b.diasSemAlugar - a.diasSemAlugar);
}
