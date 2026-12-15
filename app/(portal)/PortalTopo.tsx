"use client";

import CampoSenha from "@/components/CampoSenha";
import { useState } from "react";
import { problemaSenha, REGRA_SENHA } from "@/lib/senha";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import Link from "next/link";
import { CalendarHeart, ClipboardList, Compass, Gift, IdCard, KeyRound, LogOut, UsersRound, X, type LucideIcon } from "lucide-react";
import CompletarCadastro, { type MeuCadastro } from "@/components/CompletarCadastro";
import { ENDERECO_TOUR } from "@/lib/tour-planejador";
import ProfissionaisCliente from "@/components/planejador/ProfissionaisCliente";

type Atalho = {
  id: string;
  titulo: string;
  descricao: string;
  Icone: LucideIcon;
  href?: string;
  onClick?: () => void;
  ativo: boolean;
};

export default function PortalTopo({
  nome,
  clienteId,
  comoUsar,
  indicacoes,
  pedirDatas,
  cadastro,
}: {
  nome: string;
  clienteId?: string | null;
  comoUsar?: boolean;
  indicacoes?: boolean;
  /** "Quero alugar" (recurso "datas-portal" liberado). */
  pedirDatas?: boolean;
  /** Profissão dela (só com o recurso "cadastro-portal" liberado; null = escondido). */
  cadastro?: MeuCadastro | null;
}) {
  const supabase = createClient();
  const router = useRouter();
  const pathname = usePathname();
  const [trocando, setTrocando] = useState(false);
  const [equipe, setEquipe] = useState(false);
  const [meuCadastro, setMeuCadastro] = useState(false);
  const [senha, setSenha] = useState("");
  const [aviso, setAviso] = useState<string | null>(null);

  async function sair() {
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  }

  async function salvarSenha() {
    setAviso(null);
    const ruimSenha = problemaSenha(senha);
    if (ruimSenha) return setAviso(ruimSenha);
    const { error } = await supabase.auth.updateUser({ password: senha });
    if (error) return setAviso("Não consegui trocar a senha. Tente de novo.");
    setSenha("");
    setTrocando(false);
    setAviso("Senha trocada.");
  }

  const atalhos: Atalho[] = [
    {
      id: "pacientes",
      titulo: "Meus pacientes",
      descricao: "Planejamentos e fichas",
      Icone: ClipboardList,
      href: "/portal",
      ativo: pathname === "/portal" || /^\/portal\/(novo|[0-9a-f-]{36})/.test(pathname ?? ""),
    },
  ];
  if (pedirDatas)
    atalhos.push({ id: "datas", titulo: "Quero alugar", descricao: "Pedir datas e ver reservas", Icone: CalendarHeart, href: "/portal/datas", ativo: pathname?.startsWith("/portal/datas") ?? false });
  if (indicacoes)
    atalhos.push({ id: "indicacoes", titulo: "Indicações", descricao: "Indique e ganhe desconto", Icone: Gift, href: "/portal/indicacoes", ativo: pathname?.startsWith("/portal/indicacoes") ?? false });
  if (clienteId)
    atalhos.push({ id: "profissionais", titulo: "Profissionais", descricao: "Quem atende na clínica", Icone: UsersRound, onClick: () => setEquipe((v) => !v), ativo: equipe });
  if (cadastro)
    atalhos.push({ id: "cadastro", titulo: "Meu cadastro", descricao: "Seus dados e profissão", Icone: IdCard, onClick: () => setMeuCadastro((v) => !v), ativo: meuCadastro });
  if (comoUsar)
    atalhos.push({ id: "como-usar", titulo: "Como usar", descricao: "Passo a passo guiado", Icone: Compass, href: ENDERECO_TOUR, ativo: pathname === ENDERECO_TOUR });

  return (
    <header className="border-b border-neutral-200 bg-white">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2.5 md:px-8">
        <div className="flex min-w-0 items-center gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/harmonize-logo-full.png" alt="Harmonize" className="h-7 w-auto shrink-0 object-contain" />
          <span className="hidden truncate text-xs text-neutral-500 min-[420px]:inline">Planejador · {nome}</span>
        </div>
        <div className="flex flex-shrink-0 items-center gap-1 text-neutral-500">
          <button onClick={() => setTrocando((v) => !v)} aria-label="Trocar senha" title="Trocar senha" className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-xs font-semibold hover:text-brand-teal-dark">
            <KeyRound size={17} /> <span className="hidden sm:inline">Senha</span>
          </button>
          <button onClick={sair} aria-label="Sair" title="Sair" className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-xs font-semibold hover:text-rose-600">
            <LogOut size={17} /> <span className="hidden sm:inline">Sair</span>
          </button>
        </div>
      </div>
      {/* Atalhos grandes, cada um dizendo para que serve (pedido do dono, 15/12/2026). */}
      <nav aria-label="Menu do portal" className="mx-auto max-w-6xl px-4 pb-3 md:px-8">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {atalhos.map((a) => {
            const ativo = a.ativo;
            const conteudo = (
              <>
                <span className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl ${ativo ? "bg-white/20 text-white" : "bg-brand-teal/10 text-brand-teal-dark"}`}>
                  <a.Icone size={19} />
                </span>
                <span className="min-w-0 text-left">
                  <span className={`block text-sm font-bold leading-tight ${ativo ? "text-white" : "text-neutral-900"}`}>{a.titulo}</span>
                  <span className={`block text-[11px] leading-snug ${ativo ? "text-white/85" : "text-neutral-500"}`}>{a.descricao}</span>
                </span>
              </>
            );
            const classe = `flex min-h-[64px] items-center gap-2.5 rounded-2xl border p-2.5 transition ${
              ativo ? "border-transparent bg-brand-gradient shadow-sm" : "border-neutral-200 bg-white hover:border-brand-teal/50"
            }`;
            return a.href ? (
              <Link key={a.id} href={a.href} data-tour={`portal-${a.id}`} aria-current={ativo ? "page" : undefined} className={classe}>
                {conteudo}
              </Link>
            ) : (
              <button key={a.id} type="button" onClick={a.onClick} data-tour={`portal-${a.id}`} aria-expanded={ativo} className={classe}>
                {conteudo}
              </button>
            );
          })}
        </div>
      </nav>
      {equipe && clienteId && (
        <div className="mx-auto max-w-6xl px-4 pb-3 md:px-8">
          <div className="relative rounded-2xl border border-neutral-200 bg-white p-4">
            <button onClick={() => setEquipe(false)} aria-label="Fechar" className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full bg-neutral-100 text-neutral-500">
              <X size={15} />
            </button>
            <ProfissionaisCliente clienteId={clienteId} portal semMoldura />
            <p className="mt-2 text-[11px] text-neutral-500">Quem você cadastrar aqui aparece para escolher no campo Profissional do planejamento.</p>
          </div>
        </div>
      )}
      {meuCadastro && cadastro && (
        <div className="mx-auto max-w-6xl px-4 pb-3 md:px-8">
          <CompletarCadastro inicial={cadastro} modo="painel" onFechar={() => setMeuCadastro(false)} />
        </div>
      )}
      {(trocando || aviso) && (
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 pb-2.5 md:px-8">
          {trocando && (
            <>
              <span className="min-w-0 flex-1">
                <CampoSenha
                  value={senha}
                  onChange={(e) => setSenha(e.target.value)}
                  placeholder="Nova senha"
                  autoComplete="new-password"
                  className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-sm"
                />
              </span>
              <button onClick={salvarSenha} className="rounded-lg bg-brand-gradient px-3 py-1.5 text-sm font-semibold text-white">
                Salvar
              </button>
            </>
          )}
          {trocando && !aviso && <p className="w-full text-[11px] text-neutral-400">{REGRA_SENHA}</p>}
          {aviso && <p className="w-full text-xs text-neutral-500">{aviso}</p>}
        </div>
      )}
    </header>
  );
}
