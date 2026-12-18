// Controle de notas fiscais (14/12/2026, pedido do dono). Regras puras, sem banco:
// situação de cada locação (sem nota, pedida, emitida, mandada, dispensada),
// resumo do mês, nomes e caminhos dos anexos e a mensagem para a cliente.
// A tabela é notas_fiscais (migrations/2026-12-14-notas-fiscais.sql); os anexos
// ficam na pasta privada "notas-fiscais" do Storage, em n/<nota>/...

export type StatusNota = "pedida" | "emitida" | "dispensada" | "cancelada";

export interface NotaFiscal {
  id: string;
  client_id: string;
  rental_id: string | null;
  status: StatusNota;
  numero: string | null;
  data_emissao: string | null;
  valor: number | null;
  observacao: string | null;
  arquivo_path: string | null;
  arquivo_nome: string | null;
  xml_path: string | null;
  xml_nome: string | null;
  pedida_em: string | null;
  enviada_cliente_em: string | null;
  created_at: string;
}

/** Situação de uma locação em relação à nota. */
export type SituacaoNota = "sem_nota" | "pedida" | "emitida" | "enviada" | "dispensada";

export const ROTULO_SITUACAO: Record<SituacaoNota, string> = {
  sem_nota: "Sem nota",
  pedida: "Pedida",
  emitida: "Emitida",
  enviada: "Mandada à cliente",
  dispensada: "Não precisa",
};

/** Dias de espera depois de pedir para o aviso de nota atrasada. */
export const DIAS_PEDIDA_ATRASADA = 3;

/**
 * A nota que vale para a locação: a emitida mais recente; sem ela, a pedida;
 * depois a dispensada. Cancelada não conta (a locação volta a "sem nota").
 */
export function notaDaLocacao(notas: NotaFiscal[]): NotaFiscal | null {
  const ordem: StatusNota[] = ["emitida", "pedida", "dispensada"];
  for (const s of ordem) {
    const da = notas.filter((n) => n.status === s).sort((a, b) => b.created_at.localeCompare(a.created_at));
    if (da.length) return da[0];
  }
  return null;
}

export function situacaoDaNota(n: NotaFiscal | null): SituacaoNota {
  if (!n || n.status === "cancelada") return "sem_nota";
  if (n.status === "emitida") return n.enviada_cliente_em ? "enviada" : "emitida";
  return n.status;
}

/** Notas agrupadas por locação. */
export function notasPorLocacao(notas: NotaFiscal[]): Map<string, NotaFiscal[]> {
  const m = new Map<string, NotaFiscal[]>();
  for (const n of notas) {
    if (!n.rental_id) continue;
    const l = m.get(n.rental_id) ?? [];
    l.push(n);
    m.set(n.rental_id, l);
  }
  return m;
}

/** Dias inteiros desde o pedido (pela data de Brasília do dia `hoje`). */
export function diasDesdePedido(n: NotaFiscal, hoje: string): number | null {
  if (n.status !== "pedida" || !n.pedida_em) return null;
  const pedido = new Date(n.pedida_em).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  return Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${pedido}T12:00:00Z`)) / 86400000);
}

export function pedidaAtrasada(n: NotaFiscal, hoje: string): boolean {
  const d = diasDesdePedido(n, hoje);
  return d !== null && d >= DIAS_PEDIDA_ATRASADA;
}

export interface LinhaNota {
  rentalId: string;
  clientId: string;
  cliente: string;
  data: string;
  dataFim: string | null;
  valor: number;
  nota: NotaFiscal | null;
  situacao: SituacaoNota;
}

export interface ResumoNotas {
  locacoes: number;
  semNota: number;
  pedidas: number;
  emitidas: number;
  dispensadas: number;
  valorLocacoes: number;
  valorEmitido: number;
  valorSemNota: number;
}

export function resumoNotas(linhas: LinhaNota[]): ResumoNotas {
  const r: ResumoNotas = { locacoes: 0, semNota: 0, pedidas: 0, emitidas: 0, dispensadas: 0, valorLocacoes: 0, valorEmitido: 0, valorSemNota: 0 };
  for (const l of linhas) {
    r.locacoes++;
    r.valorLocacoes += l.valor;
    if (l.situacao === "sem_nota") {
      r.semNota++;
      r.valorSemNota += l.valor;
    } else if (l.situacao === "pedida") r.pedidas++;
    else if (l.situacao === "dispensada") r.dispensadas++;
    else {
      r.emitidas++;
      r.valorEmitido += Number(l.nota?.valor ?? l.valor);
    }
  }
  r.valorLocacoes = Math.round(r.valorLocacoes * 100) / 100;
  r.valorEmitido = Math.round(r.valorEmitido * 100) / 100;
  r.valorSemNota = Math.round(r.valorSemNota * 100) / 100;
  return r;
}

export type AbaNotas = "sem_nota" | "pedidas" | "emitidas" | "todas";

export function filtrarPorAba(linhas: LinhaNota[], aba: AbaNotas): LinhaNota[] {
  if (aba === "todas") return linhas;
  if (aba === "sem_nota") return linhas.filter((l) => l.situacao === "sem_nota");
  if (aba === "pedidas") return linhas.filter((l) => l.situacao === "pedida");
  return linhas.filter((l) => l.situacao === "emitida" || l.situacao === "enviada");
}

// ------------------------------------------------------------
// Anexos
// ------------------------------------------------------------

export const TAMANHO_MAXIMO_ANEXO = 10 * 1024 * 1024;

export type TipoAnexo = "arquivo" | "xml";

/** Tipo do anexo pelo arquivo escolhido: PDF ou foto = "arquivo"; XML = "xml"; outro = null. */
export function tipoDoAnexo(nome: string, mime: string): TipoAnexo | null {
  const ext = nome.toLowerCase().split(".").pop() ?? "";
  if (ext === "xml" || mime === "application/xml" || mime === "text/xml") return "xml";
  if (ext === "pdf" || mime === "application/pdf") return "arquivo";
  if (["jpg", "jpeg", "png", "webp"].includes(ext) || ["image/jpeg", "image/png", "image/webp"].includes(mime)) return "arquivo";
  return null;
}

/** Tipo MIME aceito pela pasta (o celular às vezes manda vazio). */
export function mimeDoAnexo(nome: string, mime: string): string {
  if (mime && mime !== "application/octet-stream") return mime === "text/xml" ? "application/xml" : mime;
  const ext = nome.toLowerCase().split(".").pop() ?? "";
  return (
    { pdf: "application/pdf", xml: "application/xml", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" } as Record<string, string>
  )[ext] ?? "application/octet-stream";
}

/** Caminho no Storage: n/<nota>/<tipo>-<carimbo>.<ext> (o banco só aceita n/<nota>/...). */
export function caminhoAnexo(notaId: string, tipo: TipoAnexo, nome: string, carimbo: number = Date.now()): string {
  const ext = (nome.toLowerCase().split(".").pop() ?? "").replace(/[^a-z0-9]/g, "") || (tipo === "xml" ? "xml" : "pdf");
  return `n/${notaId}/${tipo}-${carimbo}.${ext}`;
}

/** Nome do arquivo ao mandar para a cliente: "Nota fiscal 1234 - Camila.pdf". */
export function nomeParaCliente(n: Pick<NotaFiscal, "numero" | "arquivo_nome">, cliente: string): string {
  const ext = (n.arquivo_nome?.toLowerCase().split(".").pop() ?? "pdf").replace(/[^a-z0-9]/g, "") || "pdf";
  const nome = cliente.replace(/[\\/:*?"<>|]/g, "").trim() || "cliente";
  return `Nota fiscal${n.numero ? ` ${n.numero.replace(/[\\/:*?"<>|]/g, "")}` : ""} - ${nome}.${ext}`;
}

/** Mensagem que acompanha a nota no WhatsApp. */
export function mensagemNotaParaCliente(saudacao: string, numero: string | null, periodo: string): string {
  return `${saudacao} Segue a nota fiscal${numero ? ` nº ${numero}` : ""} da locação de ${periodo}. Qualquer dúvida, é só me chamar.`;
}

/** Valida o formulário antes de mandar ao banco; devolve a mensagem do problema ou null. */
export function problemaNota(p: { status: StatusNota; numero: string; dataEmissao: string; valor: number | null; hoje: string }): string | null {
  if (p.valor !== null && !(p.valor > 0)) return "O valor precisa ser maior que zero.";
  if (p.status === "emitida") {
    if (!p.numero.trim()) return "Informe o número da nota.";
    if (!p.dataEmissao) return "Informe a data de emissão.";
    if (p.valor === null) return "Informe o valor da nota.";
  }
  if (p.dataEmissao && p.dataEmissao > p.hoje) return "A data de emissão não pode ser depois de hoje.";
  if (p.numero.trim().length > 40) return "Número muito longo.";
  return null;
}

/** "A tabela notas_fiscais ainda não existe" (SQL não rodado). */
export function ehFaltaSqlNotas(erro: { code?: string; message?: string } | null | undefined): boolean {
  if (!erro) return false;
  return erro.code === "42P01" || erro.code === "PGRST205" || /notas_fiscais/.test(erro.message ?? "") && /does not exist|not find|schema cache/i.test(erro.message ?? "");
}

export const MSG_FALTA_SQL_NOTAS = "Falta rodar o SQL das notas fiscais.";

// "Já emitida" (18/12/2026, pedido do dono): marcar a nota como emitida com um
// toque, sem número à mão; o anexo é opcional. O banco exige número na emitida,
// então sem número grava "s/n" (dá para trocar depois em "Abrir nota").
export const NUMERO_SEM = "s/n";

export function numeroOuSem(numero: string): string {
  const n = numero.trim();
  return n ? n.slice(0, 40) : NUMERO_SEM;
}

/** Nota pedida junto com outras (cartão "Pedir uma nota só para várias locações"). */
export function ehNotaJunta(observacao: string | null | undefined): boolean {
  return !!observacao && observacao.startsWith("Pedida numa nota só");
}
