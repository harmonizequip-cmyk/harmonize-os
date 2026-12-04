// Anexos do Assistente (04/12/2026, pedido do dono): foto, print, PDF e
// arquivos que viram texto no próprio celular (Excel .xlsx, CSV, Word .docx,
// .txt). A conversão de Excel e Word é feita aqui, sem biblioteca: os dois
// são um zip de XML (lido pelo fflate). Limites para não gastar muito.

export type AnexoAssistente = { tipo: "imagem" | "pdf" | "texto"; nome: string; mime?: string; dados: string };

export const MAX_ANEXOS = 3;
export const MAX_PDF_BYTES = 3_300_000;
export const MAX_TEXTO = 60_000;
export const MAX_LINHAS_ABA = 2_000;
export const LADO_IMAGEM = 1_568;

export const ACEITOS =
  "image/*,application/pdf,.pdf,.xlsx,.csv,.txt,.md,.json,.docx,text/plain,text/csv," +
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet," +
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export type TipoArquivo = "imagem" | "pdf" | "xlsx" | "docx" | "texto" | "antigo" | "nao";

export function tipoDoArquivo(nome: string, mime: string): TipoArquivo {
  const ext = (nome.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "").trim();
  if (mime.startsWith("image/") || ["jpg", "jpeg", "png", "webp", "gif", "heic", "heif"].includes(ext)) return "imagem";
  if (mime === "application/pdf" || ext === "pdf") return "pdf";
  if (ext === "xlsx") return "xlsx";
  if (ext === "docx") return "docx";
  if (ext === "xls" || ext === "doc" || ext === "ppt") return "antigo";
  if (mime.startsWith("text/") || ["csv", "txt", "md", "json", "tsv"].includes(ext)) return "texto";
  return "nao";
}

function desescapar(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&");
}

/** Textos de <t> dentro de um trecho (strings compartilhadas e texto em linha do Excel). */
function textosT(xml: string): string {
  const out: string[] = [];
  for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out.push(desescapar(m[1]));
  return out.join("");
}

export function lerStringsCompartilhadas(xml: string): string[] {
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textosT(m[1]));
}

/** Número da coluna pela referência ("C5" = 2). */
function colunaDaRef(ref: string): number {
  const letras = ref.replace(/[0-9]/g, "");
  let n = 0;
  for (const ch of letras) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Linhas de uma aba do Excel, como listas de células (texto). */
export function lerAba(xml: string, compartilhadas: string[], maxLinhas = MAX_LINHAS_ABA): { linhas: string[][]; cortada: boolean } {
  const linhas: string[][] = [];
  let cortada = false;
  for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    if (linhas.length >= maxLinhas) {
      cortada = true;
      break;
    }
    const linha: string[] = [];
    for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1];
      const corpo = c[2] ?? "";
      const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
      const t = attrs.match(/\bt="([a-zA-Z]+)"/)?.[1];
      const v = corpo.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let valor = "";
      if (t === "s" && v != null) valor = compartilhadas[Number(v)] ?? "";
      else if (t === "inlineStr") valor = textosT(corpo);
      else if (v != null) valor = desescapar(v);
      const col = ref ? colunaDaRef(ref) : linha.length;
      while (linha.length < col) linha.push("");
      linha[col] = valor;
    }
    if (linha.some((x) => x.trim())) linhas.push(linha);
  }
  return { linhas, cortada };
}

/** Nomes das abas na ordem (workbook.xml) ligados ao arquivo da aba (rels). */
export function abasDoLivro(workbook: string, rels: string): { nome: string; arquivo: string }[] {
  const alvo = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = m[1].match(/\bId="([^"]+)"/)?.[1];
    const target = m[1].match(/\bTarget="([^"]+)"/)?.[1];
    if (id && target) alvo.set(id, target.replace(/^\/?xl\//, "").replace(/^\//, ""));
  }
  const out: { nome: string; arquivo: string }[] = [];
  for (const m of workbook.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const nome = desescapar(m[1].match(/\bname="([^"]*)"/)?.[1] ?? "Aba");
    const rid = m[1].match(/\br:id="([^"]+)"/)?.[1];
    const t = rid ? alvo.get(rid) : undefined;
    if (t) out.push({ nome, arquivo: `xl/${t}` });
  }
  return out;
}

/** Excel inteiro em texto: uma seção por aba, células separadas por tabulação. */
export function textoDoExcel(arquivos: Record<string, string>): string {
  const compart = arquivos["xl/sharedStrings.xml"] ? lerStringsCompartilhadas(arquivos["xl/sharedStrings.xml"]) : [];
  const abas = abasDoLivro(arquivos["xl/workbook.xml"] ?? "", arquivos["xl/_rels/workbook.xml.rels"] ?? "");
  const partes: string[] = [];
  for (const aba of abas) {
    const xml = arquivos[aba.arquivo];
    if (!xml) continue;
    const { linhas, cortada } = lerAba(xml, compart);
    partes.push(
      `Aba "${aba.nome}" (${linhas.length} linhas${cortada ? `, cortada nas primeiras ${MAX_LINHAS_ABA}` : ""}):\n` +
        linhas.map((l) => l.join("\t")).join("\n"),
    );
  }
  return partes.join("\n\n");
}

/** Texto do Word: um parágrafo por linha. */
export function textoDoWord(documentXml: string): string {
  const paragrafos: string[] = [];
  for (const p of documentXml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const partes: string[] = [];
    for (const t of p[1].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>/g)) partes.push(t[1] != null ? desescapar(t[1]) : "\t");
    paragrafos.push(partes.join(""));
  }
  return paragrafos.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Corta o texto no limite, avisando a IA. */
export function limitarTexto(texto: string, max = MAX_TEXTO): string {
  const aviso = "\n[... arquivo cortado aqui por ser grande demais]";
  return texto.length > max ? texto.slice(0, max - aviso.length) + aviso : texto;
}

// ---------- No navegador: arquivo escolhido → anexo pronto para mandar ----------

function lerComo<T>(f: File, modo: "texto" | "binario" | "dataurl"): Promise<T> {
  return new Promise((ok, falha) => {
    const r = new FileReader();
    r.onerror = () => falha(new Error("Não consegui ler o arquivo."));
    r.onload = () => ok(r.result as T);
    if (modo === "texto") r.readAsText(f);
    else if (modo === "binario") r.readAsArrayBuffer(f);
    else r.readAsDataURL(f);
  });
}

async function imagemReduzida(f: File): Promise<string> {
  const url = URL.createObjectURL(f);
  try {
    const img = await new Promise<HTMLImageElement>((ok, falha) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => falha(new Error("Não consegui abrir esta imagem (formato não aceito pelo navegador)."));
      i.src = url;
    });
    const escala = Math.min(1, LADO_IMAGEM / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * escala));
    c.height = Math.max(1, Math.round(img.naturalHeight * escala));
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.85).split(",")[1];
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Converte o arquivo escolhido no anexo que vai para o assistente (ou explica por que não dá). */
export async function prepararAnexo(f: File): Promise<AnexoAssistente> {
  const tipo = tipoDoArquivo(f.name, f.type);
  if (tipo === "imagem") return { tipo: "imagem", nome: f.name, mime: "image/jpeg", dados: await imagemReduzida(f) };
  if (tipo === "pdf") {
    if (f.size > MAX_PDF_BYTES) throw new Error(`O PDF "${f.name}" é grande demais (até 3 MB). Mande só as páginas que importam ou um print.`);
    const url = await lerComo<string>(f, "dataurl");
    return { tipo: "pdf", nome: f.name, mime: "application/pdf", dados: url.split(",")[1] };
  }
  if (tipo === "xlsx" || tipo === "docx") {
    const { unzipSync, strFromU8 } = await import("fflate");
    const bin = new Uint8Array(await lerComo<ArrayBuffer>(f, "binario"));
    let zip: Record<string, Uint8Array>;
    try {
      zip = unzipSync(bin, { filter: (a) => a.name.endsWith(".xml") || a.name.endsWith(".rels") });
    } catch {
      throw new Error(`Não consegui abrir "${f.name}". Salve de novo como ${tipo === "xlsx" ? ".xlsx" : ".docx"} e tente outra vez.`);
    }
    const arquivos: Record<string, string> = {};
    for (const [k, v] of Object.entries(zip)) arquivos[k] = strFromU8(v);
    const texto = tipo === "xlsx" ? textoDoExcel(arquivos) : textoDoWord(arquivos["word/document.xml"] ?? "");
    if (!texto.trim()) throw new Error(`O arquivo "${f.name}" parece vazio.`);
    return { tipo: "texto", nome: f.name, dados: limitarTexto(texto) };
  }
  if (tipo === "texto") {
    const texto = await lerComo<string>(f, "texto");
    if (!texto.trim()) throw new Error(`O arquivo "${f.name}" está vazio.`);
    return { tipo: "texto", nome: f.name, dados: limitarTexto(texto) };
  }
  if (tipo === "antigo")
    throw new Error(`"${f.name}" está no formato antigo do Office. Abra e salve como .xlsx ou .docx (ou mande em PDF).`);
  throw new Error(`Não sei ler "${f.name}". Mande foto, PDF, Excel (.xlsx), Word (.docx), CSV ou texto.`);
}
