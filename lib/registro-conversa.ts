// Registro da conversa (03/12/2026, pedido do dono): depois de falar com a cliente
// no WhatsApp, o app pergunta como ficou, o que travou, onde parou e o próximo passo.
// Grava por registrar_conversa (migration 2026-12-03-registro-conversa.sql). Aqui ficam
// os rótulos (iguais aos do SQL) e as contas do painel "Onde as conversas travam".

export type Resultado = "agendou" | "respondeu" | "vai_pensar" | "agora_nao" | "nao_quer" | "sem_resposta";
export type Objecao =
  | "preco"
  | "agenda_vazia"
  | "momento_financeiro"
  | "decide_com_outro"
  | "ja_tem_aparelho"
  | "distancia_data"
  | "taxa_reserva"
  | "sem_tempo"
  | "outro";
export type Etapa = "primeiro_contato" | "apresentacao" | "precos" | "escolha_data" | "taxa_reserva" | "pos_locacao" | "reativacao";
export type OrigemConversa =
  | "manual"
  | "relacionamento"
  | "cerebro"
  | "campanha"
  | "ficha"
  | "encaixe"
  | "agenda"
  | "saude"
  | "tarefas"
  | "funil"
  | "assistente";

export const RESULTADOS: { id: Resultado; rotulo: string }[] = [
  { id: "agendou", rotulo: "Agendou" },
  { id: "respondeu", rotulo: "Respondeu, conversa andando" },
  { id: "vai_pensar", rotulo: "Vai pensar" },
  { id: "agora_nao", rotulo: "Agora não" },
  { id: "nao_quer", rotulo: "Não quer" },
  { id: "sem_resposta", rotulo: "Não respondeu" },
];

export const OBJECOES: { id: Objecao; rotulo: string }[] = [
  { id: "preco", rotulo: "Preço" },
  { id: "agenda_vazia", rotulo: "Agenda vazia de pacientes" },
  { id: "momento_financeiro", rotulo: "Momento financeiro" },
  { id: "decide_com_outro", rotulo: "Decide com sócio ou marido" },
  { id: "ja_tem_aparelho", rotulo: "Já tem aparelho" },
  { id: "distancia_data", rotulo: "Distância ou data" },
  { id: "taxa_reserva", rotulo: "Taxa de reserva" },
  { id: "sem_tempo", rotulo: "Sem tempo agora" },
  { id: "outro", rotulo: "Outro motivo" },
];

export const ETAPAS: { id: Etapa; rotulo: string }[] = [
  { id: "primeiro_contato", rotulo: "Primeiro contato" },
  { id: "apresentacao", rotulo: "Como funciona" },
  { id: "precos", rotulo: "Preços" },
  { id: "escolha_data", rotulo: "Escolha da data" },
  { id: "taxa_reserva", rotulo: "Taxa de reserva" },
  { id: "pos_locacao", rotulo: "Pós-locação" },
  { id: "reativacao", rotulo: "Reativação" },
];

const rotuloDe = <T extends string>(lista: { id: T; rotulo: string }[], id: string | null | undefined) =>
  lista.find((x) => x.id === id)?.rotulo ?? null;
export const rotuloResultado = (id: string | null | undefined) => rotuloDe(RESULTADOS, id);
export const rotuloObjecao = (id: string | null | undefined) => rotuloDe(OBJECOES, id);
export const rotuloEtapa = (id: string | null | undefined) => rotuloDe(ETAPAS, id);

/** Resultados em que não faz sentido perguntar o que travou. */
export const SEM_TRAVA: Resultado[] = ["agendou", "sem_resposta"];

/** Próximo passo sugerido para cada resultado, em dias a partir de hoje (null = sem). */
export function diasSugeridos(r: Resultado | null): number | null {
  switch (r) {
    case "respondeu":
      return 2;
    case "vai_pensar":
      return 3;
    case "sem_resposta":
      return 3;
    case "agora_nao":
      return 30;
    default:
      return null;
  }
}

export interface RegistroConversa {
  id: string;
  client_id: string;
  resultado: Resultado;
  objecoes: Objecao[] | null;
  etapa: Etapa | null;
  proximo_passo: string | null;
  observacao: string | null;
  origem: string;
  created_at: string;
}

export interface ContagemTrava {
  id: string;
  rotulo: string;
  vezes: number;
  /** Fração (0 a 1) das conversas com alguma trava. */
  parte: number;
}

export interface ResumoTravas {
  conversas: number;
  comTrava: number;
  agendaram: number;
  objecoes: ContagemTrava[];
  etapas: ContagemTrava[];
  resultados: ContagemTrava[];
}

function contar<T extends string>(itens: T[], rotulo: (id: string) => string | null, base: number): ContagemTrava[] {
  const mapa = new Map<string, number>();
  for (const i of itens) mapa.set(i, (mapa.get(i) ?? 0) + 1);
  return [...mapa.entries()]
    .map(([id, vezes]) => ({ id, rotulo: rotulo(id) ?? id, vezes, parte: base > 0 ? vezes / base : 0 }))
    .sort((a, b) => b.vezes - a.vezes || a.rotulo.localeCompare(b.rotulo));
}

/** Onde as conversas travam: objeções, etapas em que pararam (sem as que agendaram) e resultados. */
export function resumoTravas(registros: Pick<RegistroConversa, "resultado" | "objecoes" | "etapa">[]): ResumoTravas {
  const comTrava = registros.filter((r) => (r.objecoes ?? []).length > 0);
  const naoFechou = registros.filter((r) => r.resultado !== "agendou");
  return {
    conversas: registros.length,
    comTrava: comTrava.length,
    agendaram: registros.length - naoFechou.length,
    objecoes: contar(
      comTrava.flatMap((r) => r.objecoes ?? []),
      rotuloObjecao,
      comTrava.length
    ),
    etapas: contar(
      naoFechou.map((r) => r.etapa).filter((e): e is Etapa => !!e),
      rotuloEtapa,
      naoFechou.filter((r) => !!r.etapa).length
    ),
    resultados: contar(
      registros.map((r) => r.resultado),
      rotuloResultado,
      registros.length
    ),
  };
}

/** Uma linha legível do registro, para a ficha. */
export function linhaDoRegistro(r: Pick<RegistroConversa, "resultado" | "objecoes" | "etapa" | "proximo_passo">): string {
  const partes = [rotuloResultado(r.resultado) ?? r.resultado];
  const obj = (r.objecoes ?? []).map((o) => rotuloObjecao(o) ?? o);
  if (obj.length) partes.push(`travou em ${obj.join(", ").toLowerCase()}`);
  const et = rotuloEtapa(r.etapa);
  if (et) partes.push(`parou em ${et.toLowerCase()}`);
  if (r.proximo_passo) partes.push(`voltar em ${r.proximo_passo.slice(8, 10)}/${r.proximo_passo.slice(5, 7)}`);
  return partes.join(" · ");
}

// ---------- Conversa aberta no WhatsApp, esperando a volta ao app ----------

export const CHAVE_CONVERSA_PENDENTE = "harmonize-conversa-pendente";
/** Depois disso a pendência some sem perguntar. */
export const VALIDADE_PENDENTE_MS = 12 * 60 * 60 * 1000;
/** Volta mais rápida que isso não pergunta (abriu e voltou sem conversar). */
export const MINIMO_FORA_MS = 15 * 1000;

export interface ConversaPendente {
  clientId: string;
  nome: string;
  origem: OrigemConversa;
  abertaEm: number;
}

export function lerPendente(bruto: string | null, agora: number): ConversaPendente | null {
  if (!bruto) return null;
  try {
    const p = JSON.parse(bruto) as ConversaPendente;
    if (!p || typeof p.clientId !== "string" || !p.clientId || typeof p.abertaEm !== "number") return null;
    if (agora - p.abertaEm > VALIDADE_PENDENTE_MS || p.abertaEm > agora + 60_000) return null;
    return { clientId: p.clientId, nome: String(p.nome ?? ""), origem: (p.origem as OrigemConversa) || "manual", abertaEm: p.abertaEm };
  } catch {
    return null;
  }
}

/** Já é hora de perguntar? (ficou fora do app tempo bastante para ter conversado) */
export function horaDePerguntar(p: ConversaPendente | null, agora: number): boolean {
  return !!p && agora - p.abertaEm >= MINIMO_FORA_MS && agora - p.abertaEm <= VALIDADE_PENDENTE_MS;
}

export const EVENTO_CONVERSA_ABERTA = "harmonize:conversa-aberta";
export const EVENTO_REGISTRAR_CONVERSA = "harmonize:registrar-conversa";

/** Chamada no toque que abre o WhatsApp de uma cliente: a volta ao app pergunta como foi. */
export function marcarConversaAberta(p: { clientId: string | null | undefined; nome: string | null | undefined; origem: OrigemConversa }) {
  if (typeof window === "undefined" || !p.clientId) return;
  const dado: ConversaPendente = { clientId: p.clientId, nome: (p.nome ?? "").trim(), origem: p.origem, abertaEm: Date.now() };
  try {
    localStorage.setItem(CHAVE_CONVERSA_PENDENTE, JSON.stringify(dado));
  } catch {
    // sem localStorage: segue sem perguntar
  }
  window.dispatchEvent(new CustomEvent(EVENTO_CONVERSA_ABERTA, { detail: dado }));
}

/** Abre o registro na hora (botão "Registrar conversa"). */
export function abrirRegistroConversa(p: { clientId: string; nome: string; origem: OrigemConversa }) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(EVENTO_REGISTRAR_CONVERSA, { detail: p }));
}

export const MSG_FALTA_SQL_CONVERSA = "Falta rodar o SQL do registro de conversa.";

export function faltaSqlConversa(msg: string | null | undefined): boolean {
  const m = (msg ?? "").toLowerCase();
  return (m.includes("registrar_conversa") || m.includes("conversas_registro") || m.includes("excluir_registro_conversa")) &&
    (m.includes("does not exist") || m.includes("could not find") || m.includes("schema cache") || m.includes("não existe"));
}
