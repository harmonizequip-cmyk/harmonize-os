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
  | "assistente"
  | "whatsapp";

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

// ---------- Conversas abertas no WhatsApp, perguntadas no dia seguinte ----------
// Pedido do dono (07/12/2026): perguntar na hora não funcionava, a cliente ainda
// não tinha respondido. Cada WhatsApp aberto pelo app entra numa lista no
// aparelho (uma por cliente, vale a última vez) e a pergunta aparece na primeira
// abertura do app no dia seguinte, a partir das 6 h, uma cliente por vez.

export const CHAVE_CONVERSAS_PENDENTES = "harmonize-conversas-pendentes";
/** Chave antiga (uma conversa só, perguntada na volta ao app). */
export const CHAVE_CONVERSA_PENDENTE = "harmonize-conversa-pendente";
/** Passado isso sem resposta, a pendência some. */
export const VALIDADE_PENDENTE_DIAS = 7;
/** Hora (Brasília) a partir da qual pergunta as conversas do dia anterior. */
export const HORA_DE_PERGUNTAR = 6;

export interface ConversaPendente {
  clientId: string;
  nome: string;
  origem: OrigemConversa;
  abertaEm: number;
  /** "Perguntar amanhã": só volta a perguntar a partir deste dia (AAAA-MM-DD). */
  adiadaAte?: string | null;
}

const FUSO = "America/Sao_Paulo";
function diaLocal(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}
function horaLocal(ms: number): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: FUSO, hour: "2-digit", hourCycle: "h23" }).format(new Date(ms)));
}
function diasEntre(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
}

function valida(p: unknown, agora: number): ConversaPendente | null {
  const x = p as Partial<ConversaPendente> | null;
  if (!x || typeof x.clientId !== "string" || !x.clientId || typeof x.abertaEm !== "number") return null;
  if (x.abertaEm > agora + 60_000) return null;
  if (diasEntre(diaLocal(x.abertaEm), diaLocal(agora)) > VALIDADE_PENDENTE_DIAS) return null;
  return {
    clientId: x.clientId,
    nome: String(x.nome ?? ""),
    origem: (x.origem as OrigemConversa) || "manual",
    abertaEm: x.abertaEm,
    adiadaAte: typeof x.adiadaAte === "string" ? x.adiadaAte : null,
  };
}

/** Lê a lista guardada (aceita a chave antiga, de uma conversa só). Tira vencidas e repetidas. */
export function lerPendentes(bruto: string | null, antigo: string | null, agora: number): ConversaPendente[] {
  const lista: unknown[] = [];
  try {
    const l = bruto ? JSON.parse(bruto) : [];
    if (Array.isArray(l)) lista.push(...l);
  } catch {
    // lista quebrada: começa vazia
  }
  try {
    if (antigo) lista.push(JSON.parse(antigo));
  } catch {
    // ignora
  }
  const porCliente = new Map<string, ConversaPendente>();
  for (const item of lista) {
    const p = valida(item, agora);
    if (!p) continue;
    const ja = porCliente.get(p.clientId);
    if (!ja || p.abertaEm > ja.abertaEm) porCliente.set(p.clientId, p);
  }
  return Array.from(porCliente.values()).sort((a, b) => a.abertaEm - b.abertaEm);
}

/** Junta uma conversa aberta agora (a mesma cliente no mesmo dia não se repete). */
export function comConversaAberta(lista: ConversaPendente[], nova: ConversaPendente): ConversaPendente[] {
  return [...lista.filter((p) => p.clientId !== nova.clientId), nova];
}

/** As que já podem ser perguntadas: abertas antes de hoje, depois das 6 h, sem adiamento para depois. */
export function paraPerguntar(lista: ConversaPendente[], agora: number): ConversaPendente[] {
  if (horaLocal(agora) < HORA_DE_PERGUNTAR) return [];
  const hoje = diaLocal(agora);
  return lista.filter((p) => diaLocal(p.abertaEm) < hoje && (!p.adiadaAte || p.adiadaAte <= hoje));
}

/** Tira quem já teve a conversa registrada depois de abrir o WhatsApp (pela ficha, por exemplo). */
export function semJaRegistradas(lista: ConversaPendente[], registros: { client_id: string; created_at: string }[]): ConversaPendente[] {
  return lista.filter((p) => !registros.some((r) => r.client_id === p.clientId && Date.parse(r.created_at) >= p.abertaEm));
}

/** "Perguntar amanhã": adia esta cliente um dia. */
export function adiarPendente(lista: ConversaPendente[], clientId: string, agora: number): ConversaPendente[] {
  const amanha = diaLocal(agora + 86_400_000);
  return lista.map((p) => (p.clientId === clientId ? { ...p, adiadaAte: amanha } : p));
}

/** "ontem às 15:20", "sexta às 09:10", "03/12 às 18:00". */
export function quandoFoiAberta(abertaEm: number, agora: number): string {
  const hora = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit" }).format(new Date(abertaEm));
  const dias = diasEntre(diaLocal(abertaEm), diaLocal(agora));
  if (dias <= 0) return `hoje às ${hora}`;
  if (dias === 1) return `ontem às ${hora}`;
  if (dias < 7) {
    const dia = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, weekday: "long" }).format(new Date(abertaEm)).replace("-feira", "");
    return `${dia} às ${hora}`;
  }
  const d = diaLocal(abertaEm);
  return `${d.slice(8, 10)}/${d.slice(5, 7)} às ${hora}`;
}

export const EVENTO_CONVERSA_ABERTA = "harmonize:conversa-aberta";
export const EVENTO_REGISTRAR_CONVERSA = "harmonize:registrar-conversa";

export function guardarPendentes(lista: ConversaPendente[]) {
  try {
    localStorage.setItem(CHAVE_CONVERSAS_PENDENTES, JSON.stringify(lista));
    localStorage.removeItem(CHAVE_CONVERSA_PENDENTE);
  } catch {
    // sem armazenamento
  }
}

export function lerPendentesDoAparelho(agora = Date.now()): ConversaPendente[] {
  try {
    return lerPendentes(localStorage.getItem(CHAVE_CONVERSAS_PENDENTES), localStorage.getItem(CHAVE_CONVERSA_PENDENTE), agora);
  } catch {
    return [];
  }
}

/** Chamada no toque que abre o WhatsApp de uma cliente: no dia seguinte o app pergunta como foi. */
export function marcarConversaAberta(p: { clientId: string | null | undefined; nome: string | null | undefined; origem: OrigemConversa }) {
  if (typeof window === "undefined" || !p.clientId) return;
  const agora = Date.now();
  const dado: ConversaPendente = { clientId: p.clientId, nome: (p.nome ?? "").trim(), origem: p.origem, abertaEm: agora };
  guardarPendentes(comConversaAberta(lerPendentesDoAparelho(agora), dado));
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
