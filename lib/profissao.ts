// Profissão da cliente (03/12/2026, pedido do dono; migration 2026-12-03-profissao-cliente.sql).
// Opções fixas para dar para filtrar (campanha só para dentistas, relatório por profissão).
// Toda profissão abre "Especialidade" (texto livre, opcional; pedido do dono em
// 03/12/2026); "Dona(o) de clínica" pergunta a formação; "Outra" pergunta qual.
// Os códigos são os mesmos do check de clients.profissao e de profissao_do_texto no banco.

export type Profissao =
  | "biomedica"
  | "dentista"
  | "medica"
  | "esteticista"
  | "fisioterapeuta"
  | "enfermeira"
  | "farmaceutica"
  | "dona_clinica"
  | "outra";

export const PROFISSOES: { id: Profissao; rotulo: string }[] = [
  { id: "biomedica", rotulo: "Biomédica(o)" },
  { id: "dentista", rotulo: "Dentista" },
  { id: "medica", rotulo: "Médica(o)" },
  { id: "esteticista", rotulo: "Esteticista" },
  { id: "fisioterapeuta", rotulo: "Fisioterapeuta" },
  { id: "enfermeira", rotulo: "Enfermeira(o)" },
  { id: "farmaceutica", rotulo: "Farmacêutica(o)" },
  { id: "dona_clinica", rotulo: "Dona(o) de clínica" },
  { id: "outra", rotulo: "Outra" },
];

export const ESPECIALIDADE_MAX = 80;

export function ehProfissao(v: unknown): v is Profissao {
  return typeof v === "string" && PROFISSOES.some((p) => p.id === v);
}

export function rotuloProfissao(id: string | null | undefined): string | null {
  return PROFISSOES.find((p) => p.id === id)?.rotulo ?? null;
}

const EXEMPLOS: Record<Profissao, string> = {
  biomedica: "Ex.: Estética, Análises clínicas",
  dentista: "Ex.: Harmonização orofacial, Ortodontia",
  medica: "Ex.: Dermatologia, Cirurgia plástica",
  esteticista: "Ex.: Estética facial e corporal",
  fisioterapeuta: "Ex.: Dermatofuncional",
  enfermeira: "Ex.: Estética",
  farmaceutica: "Ex.: Estética",
  dona_clinica: "Ex.: Biomédica, Esteticista, Administradora",
  outra: "Ex.: Cosmetóloga",
};

/** Qual pergunta aparece abaixo da profissão (null = nenhuma profissão escolhida). */
export function perguntaEspecialidade(p: string | null | undefined): { rotulo: string; exemplo: string } | null {
  if (!ehProfissao(p)) return null;
  if (p === "outra") return { rotulo: "Qual profissão?", exemplo: EXEMPLOS.outra };
  if (p === "dona_clinica") return { rotulo: "Sua formação ou especialidade", exemplo: EXEMPLOS.dona_clinica };
  return { rotulo: "Especialidade", exemplo: EXEMPLOS[p] };
}

/** "Médica(o) · Dermatologia" para a ficha; "Outra" mostra só o que ela escreveu. */
export function textoProfissao(p: string | null | undefined, especialidade: string | null | undefined): string | null {
  const esp = (especialidade ?? "").trim();
  if (p === "outra") return esp || "Outra profissão";
  const r = rotuloProfissao(p);
  if (!r) return null;
  return esp && perguntaEspecialidade(p) ? `${r} · ${esp}` : r;
}

/** Profissão escrita à mão (formulário Google) para o código. Igual a profissao_do_texto no banco. */
export function profissaoDoTexto(texto: string | null | undefined): Profissao | null {
  const t = (texto ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim();
  if (!t) return null;
  if (t.includes("biom")) return "biomedica";
  if (t.includes("dentist") || t.includes("odont")) return "dentista";
  if (t.includes("fisio")) return "fisioterapeuta";
  if (t.includes("enferm")) return "enfermeira";
  if (t.includes("farmac")) return "farmaceutica";
  if (t.includes("estet")) return "esteticista";
  if (t.includes("medic") || t.includes("dermato") || t.includes("plastic")) return "medica";
  if (t.includes("dono") || t.includes("dona ") || t === "dona" || t.includes("propriet") || t.includes("empresar") || t.includes("gestor")) return "dona_clinica";
  return "outra";
}
