// Cérebro: saúde do consultório da cliente (03/12/2026). Lê o histórico de
// locações de HIPRO de cada cliente e aponta, sem IA e sem custo, quem dá sinal
// de esfriar ANTES de sumir (disparos caindo, ritmo mais lento, pagamento mais
// demorado) e quem está crescendo. Regras puras, testadas em
// lib/saude-clientes.test.ts. Sumida (mais de 365 dias) fica com o Relacionamento.

import { hojeLocal } from "./period";

export interface LocacaoSaude {
  client_id: string;
  event_date: string;
  shots: number | null;
  /** Data (ou hora) em que a locação ficou paga; nulo se não está paga. */
  pago_em: string | null;
  /** Saldo em aberto (rentals_situacao_pagamento.saldo). */
  saldo?: number | null;
}

export type TipoSinal = "disparos_caindo" | "ritmo_lento" | "pagamento_lento" | "crescendo";

export interface SinalSaude {
  tipo: TipoSinal;
  titulo: string;
  detalhe: string;
}

export interface SaudeCliente {
  client_id: string;
  locacoes: number;
  ultima: string;
  sinais: SinalSaude[];
  /** Pontos de alerta (crescendo não conta). Ordena a lista. */
  gravidade: number;
  sugestao: string;
}

export const LIMITES_SAUDE = {
  /** Locações de HIPRO para ler tendência. */
  minimoLocacoes: 3,
  /** Média das 2 últimas até 60% da média das anteriores = caindo. */
  quedaDisparos: 0.6,
  /** Média das 2 últimas 40% acima da média das anteriores = crescendo. */
  altaDisparos: 1.4,
  /** Dias sem alugar acima de 1,5x o intervalo médio dela (mínimo 30). */
  fatorRitmo: 1.5,
  minimoDiasRitmo: 30,
  /** Pagamento da última 7 dias mais lento que a média e com 10 dias ou mais. */
  atrasoAMaisDias: 7,
  minimoDiasPagar: 10,
  /** Saldo aberto há 15 dias ou mais também é sinal. */
  diasSaldoAberto: 15,
  /** Acima disso é sumida (Relacionamento cuida). */
  diasSumida: 365,
};

function dias(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate.slice(0, 10)}T12:00:00Z`) - Date.parse(`${de.slice(0, 10)}T12:00:00Z`)) / 86400000);
}

function media(v: number[]): number {
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : 0;
}

function milhar(n: number): string {
  return Math.round(n).toLocaleString("pt-BR");
}

function diaDoPagamento(p: string): string {
  return p.length <= 10 ? p : hojeLocal(new Date(p));
}

/** Sinais de uma cliente (locações dela, de HIPRO, já sem teste e sem cancelada). */
export function sinaisDaCliente(
  locacoesBrutas: LocacaoSaude[],
  temReservaFutura: boolean,
  hoje: string = hojeLocal()
): SinalSaude[] {
  const L = LIMITES_SAUDE;
  const locacoes = locacoesBrutas.filter((l) => l.event_date <= hoje).sort((a, b) => a.event_date.localeCompare(b.event_date));
  if (locacoes.length < 2) return [];
  const ultima = locacoes[locacoes.length - 1].event_date;
  const semAlugar = dias(ultima, hoje);
  if (semAlugar > L.diasSumida) return [];
  const sinais: SinalSaude[] = [];

  // Disparos: média das 2 últimas contra a média das anteriores. Contagem abaixo de
  // 1.000 é lançamento incompleto (há locação com 1 disparo) e fica de fora.
  const comDisparos = locacoes.filter((l) => Number(l.shots) >= 1000);
  if (comDisparos.length >= L.minimoLocacoes) {
    const recentes = comDisparos.slice(-2).map((l) => Number(l.shots));
    const antes = comDisparos.slice(0, -2).map((l) => Number(l.shots));
    const mRec = media(recentes);
    const mAntes = media(antes);
    if (mAntes > 0 && mRec <= mAntes * L.quedaDisparos) {
      const pct = Math.round((1 - mRec / mAntes) * 100);
      sinais.push({
        tipo: "disparos_caindo",
        titulo: `Disparos caindo ${pct}%`,
        detalhe: `Média das 2 últimas: ${milhar(mRec)}. Antes: ${milhar(mAntes)} por locação.`,
      });
    } else if (mAntes > 0 && mRec >= mAntes * L.altaDisparos) {
      const pct = Math.round((mRec / mAntes - 1) * 100);
      sinais.push({
        tipo: "crescendo",
        titulo: `Disparos subindo ${pct}%`,
        detalhe: `Média das 2 últimas: ${milhar(mRec)}. Antes: ${milhar(mAntes)} por locação.`,
      });
    }
  }

  // Ritmo: sem reserva marcada e passou de 1,5x o intervalo médio dela.
  if (!temReservaFutura) {
    const intervalos = locacoes.slice(1).map((l, i) => dias(locacoes[i].event_date, l.event_date)).filter((d) => d > 0);
    const ritmo = media(intervalos);
    if (ritmo > 0 && semAlugar >= Math.max(L.minimoDiasRitmo, Math.round(ritmo * L.fatorRitmo))) {
      sinais.push({
        tipo: "ritmo_lento",
        titulo: "Ritmo mais lento",
        detalhe: `${semAlugar} dias sem alugar e sem reserva. O normal dela é a cada ${Math.round(ritmo)} dias.`,
      });
    }
  }

  // Pagamento: saldo aberto antigo, ou a última paga bem mais devagar que as outras.
  const abertas = locacoes.filter((l) => Number(l.saldo ?? 0) > 0.5 && dias(l.event_date, hoje) >= L.diasSaldoAberto);
  if (abertas.length) {
    const maisAntiga = abertas[0];
    sinais.push({
      tipo: "pagamento_lento",
      titulo: "Pagamento atrasado",
      detalhe: `${abertas.length === 1 ? "Uma locação" : `${abertas.length} locações`} com saldo em aberto, a mais antiga há ${dias(maisAntiga.event_date, hoje)} dias.`,
    });
  } else {
    const pagas = locacoes.filter((l) => l.pago_em).map((l) => Math.max(0, dias(l.event_date, diaDoPagamento(l.pago_em as string))));
    if (pagas.length >= 3) {
      const ultimaPaga = pagas[pagas.length - 1];
      const mAntes = media(pagas.slice(0, -1));
      if (ultimaPaga >= L.minimoDiasPagar && ultimaPaga >= mAntes + L.atrasoAMaisDias) {
        sinais.push({
          tipo: "pagamento_lento",
          titulo: "Pagando mais devagar",
          detalhe: `A última levou ${ultimaPaga} dias para pagar. Antes, ${Math.round(mAntes)} dias em média.`,
        });
      }
    }
  }
  return sinais;
}

const PESO: Record<TipoSinal, number> = { disparos_caindo: 2, ritmo_lento: 2, pagamento_lento: 1, crescendo: 0 };

/** O que fazer, pela combinação de sinais (tom de parceiro, nunca de cobrança). */
export function sugestaoDaSaude(sinais: SinalSaude[]): string {
  const tem = (t: TipoSinal) => sinais.some((s) => s.tipo === t);
  if (tem("disparos_caindo") && tem("ritmo_lento"))
    return "O consultório dela está esfriando. Puxe conversa sobre a agenda das pacientes e ofereça uma arte para ela divulgar o HIPRO.";
  if (tem("disparos_caindo"))
    return "Ela está atendendo menos pacientes por locação. Ofereça uma arte de divulgação ou ajuda com uma campanha para as pacientes dela.";
  if (tem("ritmo_lento")) return "Passou do ritmo dela. Pergunte como está a agenda e ofereça datas perto da cidade dela.";
  if (tem("pagamento_lento")) return "O pagamento está demorando mais. Combine a forma de pagamento antes de marcar a próxima.";
  if (tem("crescendo")) return "Ela está crescendo. Ofereça dois dias seguidos ou uma data fixa por mês.";
  return "";
}

/** Clientes com algum sinal: alertas primeiro (mais graves e de quem mais aluga), depois quem cresce. */
export function saudeDasClientes(
  locacoes: LocacaoSaude[],
  comReservaFutura: Set<string>,
  hoje: string = hojeLocal()
): SaudeCliente[] {
  const porCliente = new Map<string, LocacaoSaude[]>();
  for (const l of locacoes) {
    const lista = porCliente.get(l.client_id) ?? [];
    lista.push(l);
    porCliente.set(l.client_id, lista);
  }
  const saida: SaudeCliente[] = [];
  for (const [id, lista] of Array.from(porCliente.entries())) {
    const sinais = sinaisDaCliente(lista, comReservaFutura.has(id), hoje);
    if (!sinais.length) continue;
    const passadas = lista.filter((l) => l.event_date <= hoje).sort((a, b) => a.event_date.localeCompare(b.event_date));
    saida.push({
      client_id: id,
      locacoes: passadas.length,
      ultima: passadas[passadas.length - 1].event_date,
      sinais,
      gravidade: sinais.reduce((s, x) => s + PESO[x.tipo], 0),
      sugestao: sugestaoDaSaude(sinais),
    });
  }
  return saida.sort((a, b) => b.gravidade - a.gravidade || b.locacoes - a.locacoes || b.ultima.localeCompare(a.ultima));
}

/** Mensagem de parceiro para puxar conversa (o dono completa no WhatsApp). */
export function mensagemSaude(saudacao: string, s: Pick<SaudeCliente, "sinais">): string {
  const cresce = s.sinais.some((x) => x.tipo === "crescendo") && s.sinais.length === 1;
  if (cresce)
    return `${saudacao} Vi aqui que suas últimas locações foram ótimas, parabéns! 👏 Quer que eu já separe uma data fixa por mês para você, ou dois dias seguidos na próxima?`;
  return `${saudacao} Tudo bem por aí? Lembrei de você e queria saber como está a agenda das suas pacientes. Se ajudar, monto uma arte para você divulgar o HIPRO nos seus stories. 😊`;
}
