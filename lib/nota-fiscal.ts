// Pedido de nota fiscal ao financeiro (03/12/2026, pedido do dono). O dono escolhe
// a locação da cliente e manda pelo WhatsApp do financeiro os dados da cliente e o
// valor da locação (calculated_value, sem o deslocamento cobrado à parte: decisão
// do dono). Nada é gravado; o texto sai pronto e ele envia.

export interface ClienteNota {
  name: string;
  clinic_name?: string | null;
  contrato_nome?: string | null;
  document?: string | null;
  contrato_endereco?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  email?: string | null;
  whatsapp?: string | null;
}

export interface LocacaoNota {
  event_date: string;
  event_date_end?: string | null;
  shots: number;
  calculated_value: number;
  equipamento?: string | null;
}

const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).replace(/ /g, " ");
const limpo = (s: string | null | undefined) => (s ?? "").trim();

/** CPF (11) ou CNPJ (14) formatado; outro tamanho volta como foi digitado. */
export function formatarDocumento(doc: string | null | undefined): string {
  const d = limpo(doc).replace(/\D/g, "");
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5");
  return limpo(doc);
}

export function telefoneLegivel(tel: string | null | undefined): string {
  let d = limpo(tel).replace(/\D/g, "");
  if (d.startsWith("55") && d.length >= 12) d = d.slice(2);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return limpo(tel);
}

/** O que falta no cadastro para a nota sair certa. */
export function faltandoParaNota(c: ClienteNota): string[] {
  const falta: string[] = [];
  const doc = limpo(c.document).replace(/\D/g, "");
  if (doc.length !== 11 && doc.length !== 14) falta.push("CPF ou CNPJ");
  if (!limpo(c.contrato_endereco) && !limpo(c.address)) falta.push("endereço");
  if (!limpo(c.city)) falta.push("cidade");
  if (!limpo(c.email)) falta.push("e-mail");
  return falta;
}

export function periodoDaLocacao(l: LocacaoNota): string {
  return l.event_date_end && l.event_date_end !== l.event_date ? `${br(l.event_date)} a ${br(l.event_date_end)}` : br(l.event_date);
}

export function mensagemNotaFiscal(c: ClienteNota, l: LocacaoNota): string {
  const nao = "não informado";
  const nome = limpo(c.contrato_nome) || limpo(c.name);
  const cidade = [limpo(c.city), limpo(c.state)].filter(Boolean).join("/");
  const linhas = [
    "Olá! Preciso emitir uma nota fiscal desta locação:",
    "",
    "*Dados da cliente*",
    `Nome ou razão social: ${nome || nao}`,
    ...(limpo(c.clinic_name) && limpo(c.clinic_name) !== nome ? [`Clínica: ${limpo(c.clinic_name)}`] : []),
    `CPF/CNPJ: ${formatarDocumento(c.document) || nao}`,
    `Endereço: ${limpo(c.contrato_endereco) || limpo(c.address) || nao}`,
    `Cidade/UF: ${cidade || nao}`,
    `E-mail: ${limpo(c.email) || nao}`,
    `WhatsApp: ${telefoneLegivel(c.whatsapp) || nao}`,
    "",
    "*Serviço*",
    `Locação de equipamento${limpo(l.equipamento) ? ` (${limpo(l.equipamento)})` : ""} em ${periodoDaLocacao(l)}, ${Number(l.shots).toLocaleString("pt-BR")} disparos`,
    `Valor: ${reais(Number(l.calculated_value))}`,
    "",
    "Obrigado!",
  ];
  return linhas.join("\n");
}
