// Recursos em teste (23/11/2026, pedido do dono): todo recurso novo para as
// clientes do portal nasce "em teste" (só o dono vê, pela prévia) e só aparece
// para elas depois que o dono toca em "Testei, liberar" em Configurações >
// Recursos em teste. A lista dos liberados fica em settings.preferencias.recursos.liberados;
// o portal lê pela função recursos_liberados() (sem o SQL, tudo fica escondido).

export interface Recurso {
  id: string;
  nome: string;
  /** O que a cliente passa a ver quando for liberado. */
  descricao: string;
  /** Endereço da prévia que o dono abre para testar (com o login dele). */
  previa?: string;
  /** Desde quando existe (dd/mm/aaaa). */
  desde: string;
}

export const RECURSOS: Recurso[] = [
  {
    id: "tour-planejador",
    nome: "Tour guiado do Planejador",
    descricao:
      "Convite \"Primeira vez no Planejador?\" ao entrar no portal, botão \"Como usar\" no topo, a paciente de exemplo com 16 balões e as dicas curtas que somem com \"Entendi\" (concluir sessão, ordem da assinatura e paciente sem WhatsApp).",
    previa: "/planejador/exemplo",
    desde: "21/11/2026",
  },
  {
    id: "triagem-link",
    previa: "/triagem/exemplo",
    nome: "Triagem e termo pelo link e Enviar ficha",
    descricao:
      "No Resumo do planejamento, em cada sessão: \"Mandar triagem e termo ao paciente\" (o paciente responde e assina pelo celular dele antes do dia), \"Imprimir em branco\" e \"Enviar ficha\" (PDF da ficha do planejamento para o paciente).",
    desde: "29/11/2026",
  },
  {
    id: "lucro-planejador",
    nome: "Seu lucro na calculadora de custos",
    descricao:
      "Em Custos de disparos do planejamento: a cliente digita quanto cobra do paciente (valor total ou preço por disparo) e vê o faturamento e o lucro líquido em cada faixa de custo (0,12, 0,10, 0,07 e outro valor).",
    previa: "/planejador/exemplo",
    desde: "29/11/2026",
  },
  {
    id: "indicacoes-portal",
    nome: "Minhas indicações",
    descricao:
      "Botão \"Indicações\" no topo do portal: quem ela indicou e se já alugou, os vouchers disponíveis e os já usados (em qual locação), quanto falta para cada indicação valer 15% e \"Indicar uma colega\" com o link dela.",
    previa: "/clientes/indicacoes/como-a-cliente-ve",
    desde: "03/12/2026",
  },
  {
    id: "cadastro-portal",
    nome: "Completar o cadastro (profissão)",
    descricao:
      "Ao entrar no portal, quem ainda não tem profissão vê o cartão \"Complete seu cadastro\" (Biomédica, Dentista, Médica, Esteticista... e a especialidade), com \"Agora não\". No topo, \"Meu cadastro\" para trocar depois.",
    previa: "/planejador/completar-cadastro",
    desde: "03/12/2026",
  },
  {
    id: "datas-portal",
    nome: "Quero alugar e Minhas reservas",
    descricao:
      "Botão \"Quero alugar\" no topo do portal: a cliente marca até 6 datas (próximos 6 meses, sem domingo) e uma observação, e manda. Você recebe o aviso no celular, vê em Agenda > Pedidos de data se cada data está livre e responde no WhatsApp. Ela não vê a agenda; vê os pedidos dela e se já foram respondidos. Também \"Minhas reservas\" (e a próxima no início do portal): \"Pré-reserva\" enquanto a taxa não foi paga e \"Reservado\" quando você confirma o pagamento (ou a reserva é isenta, confirmada ou já virou locação).",
    previa: "/agenda/pedidos/como-a-cliente-ve",
    desde: "05/12/2026",
  },
];

const ID_VALIDO = /^[a-z0-9-]{1,60}$/;

/** Lista de liberados vinda do banco (qualquer formato): só textos válidos, sem repetir. */
export function lerLiberados(bruto: unknown): string[] {
  if (!Array.isArray(bruto)) return [];
  const saida: string[] = [];
  for (const v of bruto) if (typeof v === "string" && ID_VALIDO.test(v) && !saida.includes(v)) saida.push(v);
  return saida;
}

export function estaLiberado(liberados: readonly string[] | null | undefined, id: string): boolean {
  return !!liberados && liberados.includes(id);
}

/** Liga ou desliga um recurso na lista, sem mexer nos outros. */
export function alternarLiberado(liberados: readonly string[], id: string, liberar: boolean): string[] {
  const sem = liberados.filter((x) => x !== id);
  return liberar ? [...sem, id] : sem;
}
