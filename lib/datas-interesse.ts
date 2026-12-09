// Datas de interesse no formulário de cadastro (pedido do dono, 05/12/2026):
// a cliente marca as datas em que gostaria de alugar; viram uma anotação
// "Datas de interesse (pelo formulário): 07/12/2026, ..." que o Encaixe lê
// (lib/interesse-anotacoes.ts). Se a data estiver ocupada e alguém desistir,
// ela aparece primeiro em "Ver quem encaixar".
// A Edge Function cadastro-cliente repete a validação e o texto (DATAS_INTERESSE_MAX, textoDatasInteresse).

export const DATAS_INTERESSE_MAX = 6;
/** Limite de datas de interesse por cliente no mesmo mês (decisão do dono, 09/12/2026). */
export const MAX_DATAS_POR_MES = 3;

/**
 * Quantas datas a cliente já tem no mês de `iso` (as marcadas agora mais as
 * que já tinha pedido), sem contar a própria `iso`.
 */
export function datasNoMes(iso: string, marcadas: string[], jaPedidas: string[] = []): number {
  const mes = iso.slice(0, 7);
  return new Set([...marcadas, ...jaPedidas].filter((d) => d !== iso && d.slice(0, 7) === mes)).size;
}

/** Ainda cabe mais uma data no mês de `iso` (limite de MAX_DATAS_POR_MES). */
export function cabeNoMes(iso: string, marcadas: string[], jaPedidas: string[] = [], max = MAX_DATAS_POR_MES): boolean {
  return datasNoMes(iso, marcadas, jaPedidas) < max;
}

/** Tira as datas que passam do limite do mês (fica com as primeiras de cada mês). */
export function dentroDoLimitePorMes(datas: string[], jaPedidas: string[] = [], max = MAX_DATAS_POR_MES): string[] {
  const saida: string[] = [];
  for (const d of [...new Set(datas)].sort()) if (cabeNoMes(d, saida, jaPedidas, max)) saida.push(d);
  return saida;
}
/** Até quantos meses à frente dá para marcar (o mês atual conta como 0). */
export const MESES_A_FRENTE = 3;

function dm(iso: string) {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

/** Fica com datas válidas (AAAA-MM-DD), depois de hoje, fora domingo, sem repetir, em ordem, até o máximo. */
export function datasInteresseValidas(lista: unknown, hoje: string, max = DATAS_INTERESSE_MAX): string[] {
  if (!Array.isArray(lista)) return [];
  const boas = new Set<string>();
  for (const v of lista) {
    const s = String(v ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s <= hoje) continue;
    const d = new Date(`${s}T12:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s || d.getUTCDay() === 0) continue;
    boas.add(s);
  }
  return [...boas].sort().slice(0, max);
}

/** Texto da anotação (com o ano, para o Encaixe não errar o ano). */
export function textoDatasInteresse(datas: string[]): string {
  return `Datas de interesse (pelo formulário): ${datas.map(dm).join(", ")}. Se alguma ficar livre, oferecer.`;
}

export interface DiaGrade {
  iso: string | null;
  dia: number | null;
  /** Domingo ou até hoje: não dá para marcar. */
  bloqueado: boolean;
}

/** Grade do mês (semanas começando no domingo) com os dias que dá para marcar. */
export function gradeDoMes(ano: number, mes: number, hoje: string): DiaGrade[] {
  const primeiro = new Date(Date.UTC(ano, mes - 1, 1));
  const total = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  const grade: DiaGrade[] = [];
  for (let i = 0; i < primeiro.getUTCDay(); i++) grade.push({ iso: null, dia: null, bloqueado: true });
  for (let dia = 1; dia <= total; dia++) {
    const iso = `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
    const domingo = new Date(`${iso}T12:00:00Z`).getUTCDay() === 0;
    grade.push({ iso, dia, bloqueado: domingo || iso <= hoje });
  }
  return grade;
}

export function rotuloDataCurta(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const semana = d.toLocaleDateString("pt-BR", { weekday: "short", timeZone: "UTC" }).replace(".", "");
  return `${semana} ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}
