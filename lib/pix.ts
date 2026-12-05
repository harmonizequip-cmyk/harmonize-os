// Pix copia e cola (BR Code estático do Banco Central) com o valor já preenchido
// (05/12/2026, pedido do dono): a cliente cola no app do banco e a taxa de
// reserva já vem com o valor certo. Funciona em qualquer banco; não depende de
// link do Nubank. Formato EMV (ID, tamanho com 2 dígitos, valor) e CRC16-CCITT no fim.

function campo(id: string, valor: string): string {
  return `${id}${String(valor.length).padStart(2, "0")}${valor}`;
}

/** Sem acento, só letras, números e espaço, em maiúsculas, cortado no limite. */
function limpo(t: string, max: number): string {
  return t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase()
    .slice(0, max)
    .trim();
}

/** CRC16-CCITT (polinômio 0x1021, início 0xFFFF), em 4 dígitos hexadecimais maiúsculos. */
export function crc16(texto: string): string {
  let crc = 0xffff;
  for (const ch of new TextEncoder().encode(texto)) {
    crc ^= ch << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/** Chave no formato que o Pix espera (CPF/CNPJ só números, telefone com +55, e-mail em minúsculas). */
export function chaveParaCodigo(tipo: string, chave: string): string {
  const c = chave.trim();
  if (tipo === "cpf" || tipo === "cnpj") return c.replace(/\D/g, "");
  if (tipo === "telefone") {
    const d = c.replace(/\D/g, "");
    return d.startsWith("55") && d.length >= 12 ? `+${d}` : `+55${d}`;
  }
  if (tipo === "email") return c.toLowerCase();
  return c;
}

/** "João Pessoa/PB" vira "JOAO PESSOA". */
export function cidadeParaCodigo(cidade: string | null | undefined): string {
  return limpo(String(cidade ?? "").split("/")[0], 15) || "BRASIL";
}

export function pixCopiaECola(p: { chave: string; tipo?: string; nome: string; cidade?: string | null; valor?: number | null; txid?: string }): string {
  const conta = campo("00", "br.gov.bcb.pix") + campo("01", chaveParaCodigo(p.tipo ?? "aleatoria", p.chave));
  const valor = p.valor && p.valor > 0 ? campo("54", p.valor.toFixed(2)) : "";
  const txid = (p.txid ?? "***").replace(/[^A-Za-z0-9*]/g, "").slice(0, 25) || "***";
  const semCrc =
    campo("00", "01") +
    campo("26", conta) +
    campo("52", "0000") +
    campo("53", "986") +
    valor +
    campo("58", "BR") +
    campo("59", limpo(p.nome, 25) || "HARMONIZE") +
    campo("60", cidadeParaCodigo(p.cidade)) +
    campo("62", campo("05", txid)) +
    "6304";
  return semCrc + crc16(semCrc);
}
