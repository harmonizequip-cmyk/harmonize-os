// Carga da tela "Conferir extrato" (04/12/2026). O que depende do arquivo
// (lançamentos do período e conferências já feitas) a tela busca depois de ler o OFX.

import type { SupabaseClient } from "@supabase/supabase-js";
import { buscarTodas } from "./buscar-todas";
import { paraEscolha } from "./categorias";
import { fetchPreferencias } from "./settings";
import { somarSaldo } from "./ajuste-saldo";
import { saldoCaixinha } from "./conferir-extrato";

export type EscopoConferencia = "harmonize" | "pessoal";

export interface DadosConferencia {
  escopo: EscopoConferencia;
  categorias: { id: string; name: string; type: string }[];
  cartoes: { id: string; nome: string; dia_vencimento: number }[];
  nomeDono: string | null;
  contaPixPadrao: string;
  saldoApp: number;
  caixinha: { saldo: number; base: number; semBase: number };
  faltaSql: boolean;
  erro: string | null;
}

export async function carregarConferirExtrato(supabase: SupabaseClient, escopo: EscopoConferencia): Promise<DadosConferencia> {
  const origem = escopo === "harmonize" ? "transactions_contabilizaveis" : "transactions";
  const [cats, cartoes, user, contas, tabela, prefs, todos] = await Promise.all([
    supabase.from("categories").select("*").eq("scope", escopo),
    supabase.from("cartoes").select("id, nome, dia_vencimento, ativo").eq("scope", escopo).order("nome"),
    supabase.auth.getUser(),
    escopo === "harmonize" ? supabase.from("contas_pix").select("codigo, padrao") : Promise.resolve({ data: null, error: null }),
    supabase.from("extrato_conferencias").select("id").limit(1),
    fetchPreferencias(supabase),
    buscarTodas((de, ate) => {
      let q = supabase
        .from(origem)
        .select("type, amount, cartao_mov, payment_method, categories(name)")
        .eq("scope", escopo)
        .order("id")
        .range(de, ate);
      if (escopo === "pessoal") q = q.eq("is_test", false);
      return q;
    }).then(
      (data) => ({ data, erro: null as string | null }),
      (e: unknown) => ({ data: null, erro: e instanceof Error ? e.message : "erro" }),
    ),
  ]);

  let nomeDono: string | null = null;
  const uid = user.data.user?.id;
  if (uid) {
    const { data } = await supabase.from("profiles").select("name").eq("id", uid).maybeSingle();
    const n = (data as { name?: string | null } | null)?.name ?? null;
    nomeDono = n && !n.includes("@") ? n : null;
  }

  const linhas = ((todos.data ?? []) as any[]).map((t) => ({
    ...t,
    categoria: (Array.isArray(t.categories) ? t.categories[0]?.name : t.categories?.name) ?? null,
  }));
  const base = escopo === "harmonize" ? prefs.caixinhas.baseHarmonize : prefs.caixinhas.basePessoal;
  const semBase = saldoCaixinha(linhas, 0);

  const padrao = ((contas.data ?? []) as { codigo: string; padrao: boolean }[]).find((c) => c.padrao)?.codigo ?? "harmonize";

  return {
    escopo,
    categorias: paraEscolha((cats.data ?? []) as any[]).map((c: any) => ({ id: c.id, name: c.name, type: c.type })),
    cartoes: ((cartoes.data ?? []) as any[])
      .filter((c) => c.ativo !== false)
      .map((c) => ({ id: c.id, nome: c.nome, dia_vencimento: c.dia_vencimento })),
    nomeDono,
    contaPixPadrao: padrao,
    saldoApp: somarSaldo(linhas),
    caixinha: { saldo: Math.round((semBase + base) * 100) / 100, base, semBase },
    faltaSql: !!tabela.error,
    erro: cats.error?.message ?? todos.erro ?? null,
  };
}
