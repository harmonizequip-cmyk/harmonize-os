// Interesse anotado (pedido do dono, 05/12/2026): quando a anotação da cliente
// ou do lead fala de uma data ("mostrou interesse em alugar dia 7 de dezembro",
// "quer 15/01") ou de interesse em alugar ("aguardando vaga"), o Encaixe mostra
// essa pessoa primeiro. Caso que motivou: a Nalva pediu o dia 7/12, o dia ficou
// livre num HIPRO e a tela disse que não havia ninguém.

const MESES: Record<string, number> = {
  janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6,
  julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
};

function semAcento(t: string) {
  return t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function iso(ano: number, mes: number, dia: number): string | null {
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null;
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  if (d.getUTCMonth() !== mes - 1) return null;
  return `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

/**
 * Datas citadas no texto ("7 de dezembro", "dia 07/12", "15/01/2027").
 * Sem ano, vale a próxima ocorrência a partir da data da anotação (até 1 mês
 * antes dela, para "dia 30" anotado no dia 2 seguinte ainda valer o mês certo).
 */
export function datasCitadas(texto: string, anotadaEm: string): string[] {
  const t = semAcento(texto);
  const base = anotadaEm.slice(0, 10);
  const anoBase = Number(base.slice(0, 4));
  const limite = (() => {
    const d = new Date(`${base}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 31);
    return d.toISOString().slice(0, 10);
  })();
  const achadas = new Set<string>();
  const comAno = (dia: number, mes: number, ano: number | null) => {
    if (ano !== null) {
      const a = ano < 100 ? 2000 + ano : ano;
      const d = iso(a, mes, dia);
      if (d) achadas.add(d);
      return;
    }
    for (const a of [anoBase, anoBase + 1]) {
      const d = iso(a, mes, dia);
      if (d && d >= limite) {
        achadas.add(d);
        return;
      }
    }
  };
  for (const m of t.matchAll(/\b(\d{1,2})\s+de\s+(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)(?:\s+de\s+(\d{4}))?/g)) {
    comAno(Number(m[1]), MESES[m[2]], m[3] ? Number(m[3]) : null);
  }
  for (const m of t.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?\b/g)) {
    comAno(Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : null);
  }
  return [...achadas].sort();
}

const INTERESSE = /interess|quer alugar|quero alugar|querendo alugar|pensa em alugar|quer marcar|quer agendar|aguardando|esperando|lista de espera|sem vaga|nao tem vaga|nao tinha vaga|nao havia vaga|quando tiver vaga|se abrir vaga|se vagar|avisar quando|me avisa|me chama/;

const DESISTIU = /\bdesisti(u|ram|ndo)?\b/;

/** A anotação diz que ela desistiu (tira as datas citadas). */
export function falaDeDesistencia(texto: string): boolean {
  return DESISTIU.test(semAcento(texto));
}

/** A anotação fala de interesse em alugar ou de esperar uma vaga. */
export function falaDeInteresse(texto: string): boolean {
  return INTERESSE.test(semAcento(texto));
}

export interface AnotacaoCrua {
  client_id: string;
  texto: string;
  created_at: string;
}

export interface InteresseAnotado {
  /** Datas pedidas nas anotações (AAAA-MM-DD). */
  datas: string[];
  /** Anotação mais recente que fala de interesse ou de data (para mostrar na tela). */
  texto: string;
  em: string;
}

/**
 * Por pessoa, o interesse anotado: datas citadas e a anotação mais recente
 * sobre isso. Considera só anotações dos últimos `dias` (padrão 120).
 */
export function interessesAnotados(anotacoes: AnotacaoCrua[], hoje: string, dias = 120): Map<string, InteresseAnotado> {
  const desde = (() => {
    const d = new Date(`${hoje}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - dias);
    return d.toISOString().slice(0, 10);
  })();
  const mapa = new Map<string, InteresseAnotado>();
  const ordenadas = [...anotacoes].sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const a of ordenadas) {
    const em = a.created_at.slice(0, 10);
    if (em < desde) continue;
    const datas = datasCitadas(a.texto, em);
    const atual = mapa.get(a.client_id);
    // "Desistiu ... das datas: 10/12/2026" (pedido cancelado no portal): tira essas datas.
    if (DESISTIU.test(semAcento(a.texto))) {
      if (atual) {
        const restam = atual.datas.filter((d) => !datas.includes(d));
        if (restam.length === 0) mapa.delete(a.client_id);
        else mapa.set(a.client_id, { ...atual, datas: restam });
      }
      continue;
    }
    if (datas.length === 0 && !falaDeInteresse(a.texto)) continue;
    const todas = new Set([...(atual?.datas ?? []), ...datas]);
    // Mostra a mais recente que cita data; sem nenhuma com data, a mais recente de interesse.
    const trocaTexto = !atual || datas.length > 0 || atual.datas.length === 0;
    mapa.set(a.client_id, {
      datas: [...todas].sort(),
      texto: trocaTexto ? a.texto.trim() : atual.texto,
      em: trocaTexto ? a.created_at : atual.em,
    });
  }
  return mapa;
}
