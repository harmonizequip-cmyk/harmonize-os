"use client";

// Portal: a cliente informa a profissão (e a especialidade) sozinha, por
// atualizar_meu_cadastro (03/12/2026, pedido do dono: quem já tem cadastro
// completa ao entrar). Em "cartao" aparece no topo enquanto falta a profissão
// ("Agora não" esconde até a próxima vez que ela abrir o portal); em "painel"
// fica dentro do botão "Meu cadastro" do topo, para trocar depois.
// Com previa (tela do dono em Recursos em teste) nada é gravado.

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { BriefcaseMedical, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import CampoProfissao, { problemaProfissao } from "@/components/CampoProfissao";
import { ehProfissao, textoProfissao } from "@/lib/profissao";

export interface MeuCadastro {
  profissao: string | null;
  especialidade: string | null;
}

const CHAVE_ADIADO = "harmonize-completar-cadastro-adiado";

export default function CompletarCadastro({
  inicial,
  modo = "cartao",
  previa = false,
  onFechar,
}: {
  inicial: MeuCadastro | null;
  modo?: "cartao" | "painel";
  previa?: boolean;
  onFechar?: () => void;
}) {
  const router = useRouter();
  const [profissao, setProfissao] = useState(ehProfissao(inicial?.profissao) ? (inicial?.profissao as string) : "");
  const [especialidade, setEspecialidade] = useState(inicial?.especialidade ?? "");
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [pronto, setPronto] = useState(false);
  const [adiado, setAdiado] = useState(false);

  useEffect(() => {
    if (modo === "cartao" && !previa) {
      try {
        setAdiado(sessionStorage.getItem(CHAVE_ADIADO) === "1");
      } catch {}
    }
  }, [modo, previa]);

  if (modo === "cartao" && (adiado || pronto)) {
    return pronto ? (
      <p className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">Cadastro atualizado. Obrigado!</p>
    ) : null;
  }

  async function salvar() {
    setErro(null);
    const ruim = problemaProfissao(profissao, especialidade);
    if (ruim) return setErro(ruim);
    if (previa) {
      setPronto(true);
      return;
    }
    setSalvando(true);
    const { error } = await createClient().rpc("atualizar_meu_cadastro", { p_profissao: profissao, p_especialidade: especialidade });
    setSalvando(false);
    if (error) {
      setErro(/atualizar_meu_cadastro|function/i.test(error.message) ? "Ainda não dá para salvar. Fale com a Harmonize." : error.message);
      return;
    }
    if (modo === "painel") onFechar?.();
    else setPronto(true);
    router.refresh();
  }

  function agoraNao() {
    try {
      sessionStorage.setItem(CHAVE_ADIADO, "1");
    } catch {}
    setAdiado(true);
  }

  return (
    <section className={`relative rounded-2xl border bg-white p-4 ${modo === "cartao" ? "mb-4 border-brand-teal/40 shadow-sm" : "border-neutral-200"}`}>
      {modo === "painel" && onFechar && (
        <button onClick={onFechar} aria-label="Fechar" className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full bg-neutral-100 text-neutral-500">
          <X size={15} />
        </button>
      )}
      <div className="mb-3 flex items-start gap-3 pr-8">
        <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-brand-teal/10 text-brand-teal-dark">
          <BriefcaseMedical size={20} />
        </span>
        <div>
          <p className="text-base font-semibold text-neutral-900">{modo === "cartao" ? "Complete seu cadastro" : "Meu cadastro"}</p>
          <p className="text-sm text-neutral-500">
            {modo === "cartao"
              ? "Conte a sua profissão para a Harmonize. Leva 10 segundos."
              : `Profissão: ${textoProfissao(inicial?.profissao, inicial?.especialidade) ?? "não informada"}`}
          </p>
        </div>
      </div>
      <CampoProfissao
        profissao={profissao}
        especialidade={especialidade}
        onChange={(v) => {
          setProfissao(v.profissao);
          setEspecialidade(v.especialidade);
        }}
      />
      {erro && <p className="mt-2 text-sm text-rose-600">{erro}</p>}
      <div className="mt-3 flex gap-2">
        <button
          onClick={salvar}
          disabled={salvando}
          className="min-h-11 flex-1 rounded-xl bg-brand-gradient px-4 text-sm font-semibold text-white disabled:opacity-60"
        >
          {salvando ? "Salvando..." : "Salvar"}
        </button>
        {modo === "cartao" && !previa && (
          <button onClick={agoraNao} className="min-h-11 rounded-xl border border-neutral-300 px-4 text-sm font-medium text-neutral-600">
            Agora não
          </button>
        )}
      </div>
    </section>
  );
}
