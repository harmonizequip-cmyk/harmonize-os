// Acompanhamento das clientes novas (18/12/2026, pedido do dono).
//
// Quem fez a PRIMEIRA locação de HIPRO recebe uma mensagem 30, 60 e 90 dias
// depois do atendimento, para perguntar dos resultados das pacientes e da
// experiência. Nada sai sozinho: a tela mostra quem está na vez, com o
// WhatsApp pronto, e o dono marca "Mandei" ou "Pular".
//
// Sem migration: o que já foi feito fica nas anotações da cliente
// (cliente_anotacoes), com os textos de anotacaoAcompanhamento e
// anotacaoNaoEhNova. Apagar a anotação na ficha devolve o lembrete.
//
// O histórico de locações do app começa em setembro de 2026: quem alugou
// antes disso aparece como "primeira locação" sem ser. Por isso só contam
// primeiras locações a partir de INICIO_ACOMPANHAMENTO, a cliente da tabela
// antiga fica fora e o dono pode tocar em "Não é cliente nova".

import { renderizarModelo, type ModelosMensagem, type ModeloId } from "./mensagens-modelos";
import { tratamentoEPrimeiroNome, variaveisDaPessoa } from "./saudacao";
import { cumprimentoComPeriodo } from "./confirmacao";

/** Dias depois do atendimento em que cada mensagem vence. */
export const MARCOS = [30, 60, 90] as const;
export type Marco = (typeof MARCOS)[number];

/** Dias em que a mensagem fica na lista depois de vencer (depois some). */
export const JANELA_DIAS = 20;

/** Primeiras locações antes desta data não contam (histórico incompleto). */
export const INICIO_ACOMPANHAMENTO = "2026-10-01";

export const MODELO_DO_MARCO: Record<Marco, ModeloId> = {
  30: "acompanhamento30",
  60: "acompanhamento60",
  90: "acompanhamento90",
};

export interface LocacaoBase {
  clientId: string;
  /** Primeiro dia do atendimento (AAAA-MM-DD). */
  inicio: string;
  /** Último dia (igual ao início na locação de um dia). */
  fim: string;
}

export interface AnotacaoBase {
  clientId: string;
  texto: string;
}

export interface Acompanhamento {
  clientId: string;
  marco: Marco;
  /** Dia em que completou o marco (fim da primeira locação + marco). */
  dataMarco: string;
  primeiraInicio: string;
  primeiraFim: string;
  /** Dias desde que venceu (0 = hoje). */
  atraso: number;
}

const PREFIXO = "Acompanhamento da primeira locação: mensagem de ";

export function anotacaoAcompanhamento(marco: number, feito: "enviada" | "pulada"): string {
  return `${PREFIXO}${marco} dias ${feito}.`;
}

export const ANOTACAO_NAO_EH_NOVA = "Não é cliente nova: sem acompanhamento da primeira locação.";

const RE_MARCO = /Acompanhamento da primeira locação: mensagem de (\d+) dias (enviada|pulada)/;

function somarDias(data: string, dias: number): string {
  const d = new Date(`${data}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86400000);
}

/** O que já foi feito por cliente: marcos resolvidos e quem não é nova. */
export function lerAnotacoes(anotacoes: AnotacaoBase[]): { feitos: Map<string, Set<number>>; naoNovas: Set<string> } {
  const feitos = new Map<string, Set<number>>();
  const naoNovas = new Set<string>();
  for (const a of anotacoes) {
    if (a.texto.startsWith("Não é cliente nova")) {
      naoNovas.add(a.clientId);
      continue;
    }
    const m = a.texto.match(RE_MARCO);
    if (!m) continue;
    const s = feitos.get(a.clientId) ?? new Set<number>();
    s.add(Number(m[1]));
    feitos.set(a.clientId, s);
  }
  return { feitos, naoNovas };
}

/**
 * Quem está na vez hoje. Para cada cliente vale a primeira locação (a de
 * início mais cedo); o marco aparece do dia em que vence até JANELA_DIAS
 * depois, e nunca depois de o marco seguinte vencer. Se dois vencem juntos
 * (lembrete esquecido), fica só o mais novo.
 */
export function acompanhamentosDoDia(p: {
  locacoes: LocacaoBase[];
  anotacoes: AnotacaoBase[];
  hoje: string;
  /** Clientes que não entram (tabela antiga, teste). */
  fora?: Set<string>;
  inicio?: string;
}): Acompanhamento[] {
  const inicio = p.inicio ?? INICIO_ACOMPANHAMENTO;
  const primeira = new Map<string, LocacaoBase>();
  for (const l of p.locacoes) {
    const atual = primeira.get(l.clientId);
    if (!atual || l.inicio < atual.inicio) primeira.set(l.clientId, l);
  }
  const { feitos, naoNovas } = lerAnotacoes(p.anotacoes);
  const saida: Acompanhamento[] = [];
  for (const [clientId, loc] of primeira) {
    if (loc.inicio < inicio || naoNovas.has(clientId) || p.fora?.has(clientId)) continue;
    const fim = loc.fim && loc.fim >= loc.inicio ? loc.fim : loc.inicio;
    let escolhido: Acompanhamento | null = null;
    MARCOS.forEach((marco, i) => {
      const dataMarco = somarDias(fim, marco);
      if (dataMarco > p.hoje) return;
      const proximo = MARCOS[i + 1];
      if (proximo && somarDias(fim, proximo) <= p.hoje) return;
      const atraso = diasEntre(dataMarco, p.hoje);
      if (atraso > JANELA_DIAS) return;
      if (feitos.get(clientId)?.has(marco)) return;
      escolhido = { clientId, marco, dataMarco, primeiraInicio: loc.inicio, primeiraFim: fim, atraso };
    });
    if (escolhido) saida.push(escolhido);
  }
  return saida.sort((a, b) => b.atraso - a.atraso || a.dataMarco.localeCompare(b.dataMarco));
}

const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

/** "Novembro" (mês do atendimento). */
export function mesDaData(data: string): string {
  return MESES[Number(data.slice(5, 7)) - 1] ?? "";
}

/** "14" no mesmo mês de hoje; "28/11" em outro mês. */
export function diaDoMarco(dataMarco: string, hoje: string): string {
  const dia = String(Number(dataMarco.slice(8, 10)));
  return dataMarco.slice(0, 7) === hoje.slice(0, 7) ? dia : `${dataMarco.slice(8, 10)}/${dataMarco.slice(5, 7)}`;
}

export function mensagemAcompanhamento(
  p: {
    marco: Marco;
    dataMarco: string;
    primeiraInicio: string;
    hoje: string;
    name?: string | null;
    treatment?: string | null;
    displayName?: string | null;
    agora?: Date;
  },
  modelos?: Partial<ModelosMensagem> | null
): string {
  const pessoa = variaveisDaPessoa(p);
  const { tratamento } = tratamentoEPrimeiroNome(p);
  return renderizarModelo(
    MODELO_DO_MARCO[p.marco],
    {
      ...pessoa,
      cumprimento: cumprimentoComPeriodo(pessoa.nome, p.agora ?? new Date()),
      das_pacientes: tratamento === "Dr." ? "dos pacientes" : "das pacientes",
      mes: mesDaData(p.primeiraInicio),
      dia: diaDoMarco(p.dataMarco, p.hoje),
    },
    modelos
  );
}
