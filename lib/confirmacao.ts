import { formatDate } from "./format";
import { tratamentoEPrimeiroNome, variaveisDaPessoa } from "./saudacao";
import { renderizarModelo, type ModelosMensagem } from "./mensagens-modelos";

/**
 * Monta a mensagem do botão "Pedir confirmação no WhatsApp".
 *
 * A mensagem depende só do nome do cliente e da data: nunca do
 * equipamento (HIPRO 1/HIPRO 2) nem de qualquer outro dado interno.
 *
 * Saudação: tratamento e primeiro nome, na mesma regra das outras
 * mensagens (lib/saudacao.ts). Vem do cadastro (Tratamento e Nome de
 * exibição) e, na falta deles, do campo "Nome" ("DRA. SIMONE KARLA -
 * BOM JARDIM" vira "Dra. Simone").
 *
 * A mensagem vai sempre inteira. Antes, cadastro sem Tratamento ou Nome de
 * exibição reduzia tudo a "Olá! 😊" para forçar o preenchimento; com
 * quase todos os cadastros nessa situação, a regra só impedia o envio.
 * cadastroIncompleto agora só é verdadeiro quando não dá para tirar nome
 * nenhum, e nesse caso a saudação fica genérica.
 */
export function buildPedidoConfirmacaoMessage(params: {
  name?: string | null;
  treatment: string | null | undefined;
  displayName: string | null | undefined;
  dateStart: string;
  modelos?: Partial<ModelosMensagem> | null;
  /** Cliente marcada como "Especialização" no cadastro: usa o modelo próprio. */
  especializacao?: boolean;
  /** Quantos HIPROs ela tem reservados no dia (1 se não souber). */
  hipros?: number;
  /** Hora de agora, para o "bom dia/boa tarde/boa noite" (padrão: agora). */
  agora?: Date;
}): { message: string; cadastroIncompleto: boolean } {
  const { primeiroNome } = tratamentoEPrimeiroNome({
    name: params.name,
    treatment: params.treatment,
    displayName: params.displayName,
  });

  if (params.especializacao) {
    const pessoa = variaveisDaPessoa(params);
    const message = renderizarModelo(
      "confirmacaoEspecializacao",
      {
        ...pessoa,
        cumprimento: cumprimentoComPeriodo(pessoa.nome, params.agora ?? new Date()),
        data: formatDate(params.dateStart),
        hipros: textoHipros(params.hipros ?? 1),
      },
      params.modelos
    );
    return { message, cadastroIncompleto: !primeiroNome };
  }

  // Texto editável em Configurações > Mensagens; sem modelo salvo, o de sempre
  // ("Olá! 😊" quando não há nome).
  const message = renderizarModelo(
    "confirmacao",
    { ...variaveisDaPessoa(params), data: formatDate(params.dateStart) },
    params.modelos
  );
  return { message, cadastroIncompleto: !primeiroNome };
}

/** "bom dia" (até 11h59), "boa tarde" (até 17h59) ou "boa noite", no horário de Brasília. */
export function periodoDoDia(agora: Date): string {
  const hora = Number(
    new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", hour12: false, timeZone: "America/Sao_Paulo" }).format(agora)
  ) % 24;
  if (hora >= 5 && hora < 12) return "bom dia";
  if (hora >= 12 && hora < 18) return "boa tarde";
  return "boa noite";
}

/** "Olá, Dra. Mayara, boa tarde!" (sem nome: "Olá, boa tarde!"). */
export function cumprimentoComPeriodo(nome: string, agora: Date): string {
  const periodo = periodoDoDia(agora);
  return nome ? `Olá, ${nome}, ${periodo}!` : `Olá, ${periodo}!`;
}

/** Quantos HIPROs vão estar com ela no dia, em texto. */
export function textoHipros(n: number): string {
  return n >= 2 ? "os dois HIPROs estarão disponíveis" : "o HIPRO estará disponível";
}
