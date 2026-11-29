"use client";

// Página pública /triagem/<token> (pedido do dono, 29/11/2026): o paciente
// abre pelo link do WhatsApp, marca o que tiver na triagem, lê o termo, marca
// "Li e concordo" e assina com o dedo. Fala com a Edge Function
// "triagem-paciente", que confere o token (7 dias, uso único). Sem login.

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, ShieldCheck } from "lucide-react";
import CanvasAssinatura, { type CanvasAssinaturaApi } from "@/components/planejador/CanvasAssinatura";
import { CONTRAINDICACOES, registroDoPaciente, type Contraindicacao } from "@/lib/triagem-hipro";
import { hojeLocal } from "@/lib/period";
import { TERMO_PARAGRAFOS, TERMO_TITULO, TERMO_VERSAO } from "@/lib/consentimento-hipro";

const URL_FUNCAO = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/triagem-paciente`;
const CABECALHOS = { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", "Content-Type": "application/json" };

interface Dados {
  paciente: string;
  sessao: number;
  sessoes: number;
  procedimento: string;
  profissional: string;
  data: string | null;
  clinica: string | null;
  /** Primeiro cadastro: a ficha ainda não tem WhatsApp ou nascimento. */
  pede_cadastro?: boolean;
}

function dataBr(iso: string | null) {
  if (!iso) return "";
  const [a, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${a}`;
}

function paraDataUrl(b: Blob): Promise<string> {
  return new Promise((ok, erro) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => erro(new Error("Não consegui ler a assinatura."));
    r.readAsDataURL(b);
  });
}

/** Prévia do dono (Recursos em teste): /triagem/exemplo, com dados de exemplo e nada enviado. */
const EXEMPLO: Dados = { paciente: "Maria (exemplo)", sessao: 1, sessoes: 2, procedimento: "Full Face", profissional: "Dra. Ana", data: null, clinica: "Clínica de exemplo", pede_cadastro: true };

export default function TriagemPaciente({ token }: { token: string }) {
  const demo = token === "exemplo";
  const [estado, setEstado] = useState<"carregando" | "pronto" | "invalido" | "enviado">("carregando");
  const [motivo, setMotivo] = useState("");
  const [dados, setDados] = useState<Dados | null>(null);
  const [marcadas, setMarcadas] = useState<Record<string, boolean>>({});
  const [nenhuma, setNenhuma] = useState(false);
  const [termo, setTermo] = useState(false);
  const [nome, setNome] = useState("");
  const [nascimento, setNascimento] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [temAssinatura, setTemAssinatura] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const canvas = useRef<CanvasAssinaturaApi>(null);

  useEffect(() => {
    if (demo) {
      setDados(EXEMPLO);
      setNome(EXEMPLO.paciente);
      setEstado("pronto");
      return;
    }
    fetch(`${URL_FUNCAO}?token=${encodeURIComponent(token)}`, { headers: CABECALHOS })
      .then((r) => r.json())
      .then((j) => {
        if (!j?.ok) {
          setMotivo(j?.motivo ?? "Este link não é válido.");
          setEstado(j?.respondida ? "enviado" : "invalido");
          return;
        }
        setDados(j as Dados);
        setNome(String(j.paciente ?? ""));
        setEstado("pronto");
      })
      .catch(() => {
        setMotivo("Não consegui abrir agora. Confira a internet e tente de novo.");
        setEstado("invalido");
      });
  }, [token, demo]);

  const algumaMarcada = Object.values(marcadas).some(Boolean);

  function marcar(id: string, v: boolean) {
    setMarcadas((m) => ({ ...m, [id]: v }));
    if (v) setNenhuma(false);
  }

  async function enviar() {
    setErro(null);
    if (!algumaMarcada && !nenhuma) return setErro("Marque o que você tem, ou \"Não tenho nenhuma destas condições\".");
    if (!termo) return setErro("Leia o termo e marque \"Li e concordo\".");
    if (!nome.trim()) return setErro("Escreva o seu nome completo.");
    const pede = !!dados?.pede_cadastro;
    const zap = whatsapp.replace(/\D/g, "");
    if (pede) {
      if (nome.trim().split(/\s+/).length < 2) return setErro("Escreva o seu nome completo (nome e sobrenome).");
      if (!nascimento) return setErro("Preencha a sua data de nascimento.");
      if (nascimento > hojeLocal() || nascimento < "1900-01-01") return setErro("Confira a data de nascimento.");
      if (zap.length < 10 || zap.length > 13) return setErro("Escreva o seu WhatsApp com DDD.");
    }
    const b = await canvas.current?.exportar();
    if (!b) return setErro("Falta a sua assinatura no quadro.");
    if (demo) {
      setMotivo("Esta é a prévia: nada foi enviado. Com um paciente de verdade, a resposta e a assinatura chegam no planejamento e você recebe um aviso no celular.");
      setEstado("enviado");
      window.scrollTo({ top: 0 });
      return;
    }
    setEnviando(true);
    try {
      const imagem = await paraDataUrl(b);
      const triagem = registroDoPaciente(marcadas, termo);
      const r = await fetch(URL_FUNCAO, { method: "POST", headers: CABECALHOS, body: JSON.stringify({ token, nome, triagem, imagem, ...(pede ? { nascimento, whatsapp: zap } : {}) }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) {
        setErro(j.erro ?? "Não consegui enviar. Tente de novo.");
        return;
      }
      setEstado("enviado");
      window.scrollTo({ top: 0 });
    } catch {
      setErro("Não consegui enviar. Confira a internet e tente de novo.");
    } finally {
      setEnviando(false);
    }
  }

  const caixa = (c: Contraindicacao) => {
    const on = !!marcadas[c.id];
    const tom = c.tipo === "absoluta" ? "ring-rose-300 bg-rose-50" : "ring-amber-300 bg-amber-50";
    return (
      <label key={c.id} className={`flex min-h-12 cursor-pointer items-start gap-3 rounded-xl px-3 py-2.5 ring-1 ${on ? tom : "bg-white ring-neutral-200"}`}>
        <input type="checkbox" checked={on} onChange={(e) => marcar(c.id, e.target.checked)} className="mt-0.5 h-5 w-5 flex-shrink-0 accent-teal-600" />
        <span className="min-w-0 text-[15px] text-neutral-800">
          {c.texto}
          {c.detalhe && <span className="block text-xs text-neutral-500">{c.detalhe}</span>}
        </span>
      </label>
    );
  };

  return (
    <main className="min-h-screen bg-[#F3F6F7] pb-16">
      <div className="mx-auto max-w-xl px-4 pt-6">
        <div className="flex items-center justify-between">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/harmonize-logo-full.png" alt="Harmonize" className="h-9" />
          <span className="rounded-full bg-white px-3 py-1 text-[11px] font-bold text-teal-700 ring-1 ring-teal-200">HIPRO</span>
        </div>

        {estado === "carregando" && (
          <p className="mt-10 flex items-center justify-center gap-2 text-sm text-neutral-500">
            <Loader2 size={16} className="animate-spin" /> Abrindo...
          </p>
        )}

        {estado === "invalido" && <p className="mt-8 rounded-2xl bg-white p-5 text-center text-[15px] text-neutral-700 ring-1 ring-neutral-200">{motivo}</p>}

        {estado === "enviado" && (
          <div className="mt-8 rounded-3xl bg-white p-6 text-center ring-1 ring-neutral-200">
            <CheckCircle2 size={44} className="mx-auto text-emerald-600" />
            <p className="mt-3 text-lg font-extrabold text-neutral-900">Pronto, obrigado!</p>
            <p className="mt-1 text-[15px] text-neutral-600">{motivo || "Sua triagem e o termo assinados chegaram para a profissional. Até o dia do procedimento!"}</p>
          </div>
        )}

        {estado === "pronto" && dados && (
          <div className="mt-5 space-y-4">
            {demo && (
              <p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900 ring-1 ring-amber-200">
                Prévia: é assim que o paciente vê o link. Pode marcar e assinar à vontade; nada é enviado.
              </p>
            )}
            <section className="rounded-3xl bg-white p-5 ring-1 ring-neutral-200">
              <p className="text-xs font-bold uppercase tracking-wider text-teal-700">Antes do procedimento</p>
              <h1 className="mt-1 text-xl font-extrabold text-neutral-900">Triagem e termo de consentimento</h1>
              <p className="mt-2 text-[15px] text-neutral-600">
                {dados.paciente ? `${dados.paciente}, ` : ""}responda com atenção. Leva uns 3 minutos e você assina com o dedo, aqui mesmo.
              </p>
              <div className="mt-3 space-y-0.5 text-sm text-neutral-600">
                {dados.clinica && <p>Clínica: <b className="text-neutral-800">{dados.clinica}</b></p>}
                {dados.profissional && <p>Profissional: <b className="text-neutral-800">{dados.profissional}</b></p>}
                {dados.data && <p>Data: <b className="text-neutral-800">{dataBr(dados.data)}</b>{dados.sessoes > 1 ? ` · Sessão ${dados.sessao} de ${dados.sessoes}` : ""}</p>}
              </div>
            </section>

            {dados.pede_cadastro && (
              <section className="space-y-3 rounded-3xl bg-white p-5 ring-1 ring-neutral-200">
                <p className="text-base font-extrabold text-neutral-900">1. Seus dados</p>
                <p className="text-sm text-neutral-600">É o seu primeiro cadastro na clínica.</p>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-neutral-500">Nome completo</span>
                  <input value={nome} onChange={(e) => setNome(e.target.value)} autoComplete="name" className="w-full rounded-xl bg-white px-3.5 py-3 text-[16px] text-neutral-900 ring-1 ring-neutral-300 outline-none focus:ring-2 focus:ring-teal-500" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-neutral-500">Data de nascimento</span>
                  <input type="date" value={nascimento} onChange={(e) => setNascimento(e.target.value)} max={hojeLocal()} autoComplete="bday" className="w-full rounded-xl bg-white px-3.5 py-3 text-[16px] text-neutral-900 ring-1 ring-neutral-300 outline-none focus:ring-2 focus:ring-teal-500" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-neutral-500">WhatsApp com DDD</span>
                  <input type="tel" inputMode="tel" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} placeholder="(83) 99999-0000" autoComplete="tel" className="w-full rounded-xl bg-white px-3.5 py-3 text-[16px] text-neutral-900 ring-1 ring-neutral-300 outline-none focus:ring-2 focus:ring-teal-500" />
                </label>
              </section>
            )}

            <section className="space-y-2 rounded-3xl bg-white p-5 ring-1 ring-neutral-200">
              <p className="text-base font-extrabold text-neutral-900">{dados.pede_cadastro ? "2" : "1"}. Triagem de saúde</p>
              <p className="text-sm text-neutral-600">Marque o que se aplica a você hoje.</p>
              <div className="space-y-1.5 pt-1">{CONTRAINDICACOES.map(caixa)}</div>
              <label className={`mt-2 flex min-h-12 cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 ring-1 ${nenhuma ? "bg-emerald-50 ring-emerald-300" : "bg-white ring-neutral-200"}`}>
                <input
                  type="checkbox"
                  checked={nenhuma}
                  onChange={(e) => {
                    setNenhuma(e.target.checked);
                    if (e.target.checked) setMarcadas({});
                  }}
                  className="h-5 w-5 flex-shrink-0 accent-teal-600"
                />
                <span className="text-[15px] font-semibold text-neutral-800">Não tenho nenhuma destas condições</span>
              </label>
              {algumaMarcada && (
                <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
                  Obrigado por avisar. A profissional vai conversar com você sobre isso antes do procedimento.
                </p>
              )}
            </section>

            <section className="space-y-3 rounded-3xl bg-white p-5 ring-1 ring-neutral-200">
              <p className="text-base font-extrabold text-neutral-900">{dados.pede_cadastro ? "3" : "2"}. {TERMO_TITULO}</p>
              <div className="space-y-2.5 rounded-xl bg-neutral-50 p-3 text-[15px] leading-relaxed text-neutral-800 ring-1 ring-neutral-200">
                {TERMO_PARAGRAFOS.map((t, i) => (
                  <p key={i}>{t}</p>
                ))}
              </div>
              <label className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 ring-1 ${termo ? "bg-teal-50 ring-teal-300" : "bg-white ring-neutral-200"}`}>
                <input type="checkbox" checked={termo} onChange={(e) => setTermo(e.target.checked)} className="h-5 w-5 flex-shrink-0 accent-teal-600" />
                <span className="text-[15px] font-bold text-neutral-800">Li e concordo</span>
              </label>
              <p className="text-[11px] text-neutral-400">Versão do termo: {TERMO_VERSAO}</p>
            </section>

            <section className="space-y-3 rounded-3xl bg-white p-5 ring-1 ring-neutral-200">
              <p className="text-base font-extrabold text-neutral-900">{dados.pede_cadastro ? "4" : "3"}. Sua assinatura</p>
              {!dados.pede_cadastro && (
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-neutral-500">Nome completo</span>
                  <input value={nome} onChange={(e) => setNome(e.target.value)} autoComplete="name" className="w-full rounded-xl bg-white px-3.5 py-3 text-[16px] text-neutral-900 ring-1 ring-neutral-300 outline-none focus:ring-2 focus:ring-teal-500" />
                </label>
              )}
              <CanvasAssinatura ref={canvas} rotulo="Sua assinatura" onMudou={setTemAssinatura} />
              <p className="flex items-start gap-2 text-xs text-neutral-500">
                <ShieldCheck size={14} className="mt-0.5 flex-shrink-0" /> Assinatura eletrônica simples. Suas respostas vão só para a clínica.
              </p>
            </section>

            {erro && <p className="rounded-2xl bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700 ring-1 ring-rose-200">{erro}</p>}

            <button
              type="button"
              onClick={enviar}
              disabled={enviando || !temAssinatura}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-teal-600 py-4 text-base font-extrabold text-white shadow-lg disabled:opacity-50"
            >
              {enviando ? <Loader2 size={18} className="animate-spin" /> : <CheckCircle2 size={18} />} {enviando ? "Enviando..." : "Assinar e enviar"}
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
