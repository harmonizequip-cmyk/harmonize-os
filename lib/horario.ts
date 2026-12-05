// Horário do atendimento (pedido do dono, 05/12/2026): opcional, guardado em
// calendar_events.time_start/time_end (colunas que já existiam, sem migration).
// O banco recusa fim antes do início (check calendar_events_time_check).

/** "09:00:00" ou "09:00" → "09:00"; vazio ou inválido → null. */
export function horaCurta(t: string | null | undefined): string | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

/** "às 09:00" ou "das 09:00 às 13:00"; sem início, null. */
export function textoHorario(inicio: string | null | undefined, fim?: string | null): string | null {
  const i = horaCurta(inicio);
  if (!i) return null;
  const f = horaCurta(fim);
  return f && f > i ? `das ${i} às ${f}` : `às ${i}`;
}

/** Erro para mostrar na tela, ou null se está bom. Fim sem início não vale. */
export function problemaHorario(inicio: string, fim: string): string | null {
  const i = horaCurta(inicio);
  const f = horaCurta(fim);
  if (fim.trim() && !i) return "Preencha o horário de início.";
  if (i && f && f <= i) return "O horário final precisa ser depois do início.";
  return null;
}

/** Valores para gravar (null quando vazio). */
export function horarioParaGravar(inicio: string, fim: string): { time_start: string | null; time_end: string | null } {
  const i = horaCurta(inicio);
  return { time_start: i, time_end: i ? horaCurta(fim) : null };
}
