"use client";

// Cérebro 3.5 (03/12/2026): a fila do insight. Uma cliente por vez, com a
// mensagem pronta (modelo tirado do "próximo passo", editável), "Abrir conversa"
// (abre o WhatsApp e registra), "Já falei" e "Pular". Cada conversa vira contato
// do insight (mede o resultado em 30 dias) e conversa no Relacionamento.

import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Check, CircleCheck, MessageCircle, SkipForward, UserRound, X } from "lucide-react";
import { buildWhatsAppLink } from "@/lib/format";
import { mensagemParaPessoa, problemasDaMensagem } from "@/lib/campanhas";
import { modeloDaAcao } from "@/lib/insights";
import { avisar } from "@/components/Dialogos";
import MelhorarNeurovendas from "@/components/MelhorarNeurovendas";

export interface ClienteFila {
  id: string;
  name: string;
  display_name: string | null;
  treatment: string | null;
  whatsapp: string | null;
  city: string | null;
  is_client: boolean | null;
}

function nomeCurto(c: ClienteFila) {
  return [c.treatment, c.display_name || c.name].filter(Boolean).join(" ");
}

export default function FilaInsight({
  titulo,
  acao,
  clientes,
  contatos,
  podeMarcarFeito,
  onContato,
  onMarcarFeito,
  onFechar,
}: {
  titulo: string;
  acao: string | null;
  clientes: ClienteFila[];
  contatos: Record<string, string>;
  podeMarcarFeito: boolean;
  onContato: (c: ClienteFila, comoFoi: string) => Promise<boolean>;
  onMarcarFeito: () => void;
  onFechar: () => void;
}) {
  const [modelo, setModelo] = useState(() => modeloDaAcao(acao));
  const [editando, setEditando] = useState(false);
  const [pulados, setPulados] = useState<Set<string>>(new Set());
  const [escolhida, setEscolhida] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const problemas = problemasDaMensagem(modelo);

  const pendentes = useMemo(() => clientes.filter((c) => !contatos[c.id] && !pulados.has(c.id)), [clientes, contatos, pulados]);
  const atual = clientes.find((c) => c.id === escolhida && !contatos[c.id]) ?? pendentes[0] ?? null;
  const chamadas = clientes.filter((c) => contatos[c.id]).length;
  const mensagem = atual && !problemas.length ? mensagemParaPessoa(modelo, { nome: atual.name, treatment: atual.treatment, displayName: atual.display_name, cidade: atual.city }) : "";

  function proxima(id: string) {
    setEscolhida(null);
    setPulados((p) => {
      const n = new Set(p);
      n.delete(id);
      return n;
    });
  }

  async function abrir() {
    if (!atual || problemas.length) return;
    const link = buildWhatsAppLink(atual.whatsapp, mensagem);
    if (!link) return;
    window.open(link, "_blank");
    setOcupado(true);
    if (await onContato(atual, "WhatsApp")) proxima(atual.id);
    setOcupado(false);
  }

  async function jaFalei() {
    if (!atual) return;
    setOcupado(true);
    if (await onContato(atual, "registrado")) proxima(atual.id);
    setOcupado(false);
  }

  function pular() {
    if (!atual) return;
    setPulados((p) => new Set(p).add(atual.id));
    setEscolhida(null);
  }

  function inserir(v: string) {
    setModelo((m) => (m.endsWith(" ") || !m ? m : m + " ") + `{${v}}`);
  }

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/40 sm:items-center" onClick={onFechar}>
      <div
        className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl bg-white shadow-xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-neutral-100 p-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-brand-teal-dark">Fila do insight</p>
            <p className="text-[15px] font-semibold leading-snug text-neutral-900">{titulo}</p>
            <p className="mt-1 text-xs text-neutral-500">
              {chamadas} de {clientes.length} chamadas
            </p>
          </div>
          <button onClick={onFechar} aria-label="Fechar" className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100">
            <X size={18} />
          </button>
        </div>

        <div className="space-y-3 overflow-y-auto p-4">
          <div className="rounded-2xl border border-neutral-200 p-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-neutral-700">Mensagem</p>
              <button onClick={() => setEditando((v) => !v)} className="text-xs font-medium text-brand-teal-dark">
                {editando ? "Pronto" : "Editar"}
              </button>
            </div>
            {editando ? (
              <div className="mt-2 space-y-2">
                <textarea
                  value={modelo}
                  onChange={(e) => setModelo(e.target.value)}
                  rows={5}
                  className="w-full rounded-xl border border-neutral-200 p-2.5 text-sm"
                />
                <div className="flex flex-wrap gap-1.5">
                  {["saudacao", "nome", "cidade"].map((v) => (
                    <button key={v} onClick={() => inserir(v)} className="rounded-full border border-neutral-200 px-2.5 py-1 text-xs text-neutral-600">
                      + {`{${v}}`}
                    </button>
                  ))}
                </div>
                <MelhorarNeurovendas
                  texto={modelo}
                  situacao={`Abordagem de um insight do Cérebro: "${titulo}". Próximo passo sugerido: ${acao ?? "não informado"}`}
                  variaveis={["saudacao", "nome", "cidade"]}
                  onUsar={setModelo}
                />
                <p className="text-[11px] text-neutral-500">{"{saudacao}"} vira "Olá, Dra. Ana!", {"{nome}"} vira "Dra. Ana" e {"{cidade}"} a cidade dela.</p>
              </div>
            ) : (
              <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-sm text-neutral-600">{modelo}</p>
            )}
            {problemas.length > 0 && <p className="mt-2 text-xs text-rose-700">{problemas.join(" ")}</p>}
          </div>

          {atual ? (
            <div className="rounded-2xl border border-brand-teal/30 bg-brand-teal/5 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-base font-semibold text-neutral-900">{nomeCurto(atual)}</p>
                  <p className="text-xs text-neutral-500">{atual.city || "sem cidade no cadastro"}</p>
                </div>
                <Link href={`/clientes/${atual.id}`} className="flex flex-shrink-0 items-center gap-1 rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-xs text-neutral-600">
                  <UserRound size={13} /> Ficha
                </Link>
              </div>
              {mensagem && <p className="mt-3 whitespace-pre-wrap rounded-xl bg-white p-3 text-sm leading-relaxed text-neutral-800">{mensagem}</p>}
              <div className="mt-3 space-y-2">
                {atual.whatsapp ? (
                  <button
                    onClick={abrir}
                    disabled={ocupado || problemas.length > 0}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white disabled:opacity-60"
                  >
                    <MessageCircle size={16} /> Abrir conversa
                  </button>
                ) : (
                  <p className="rounded-xl bg-neutral-100 px-3 py-2.5 text-center text-sm text-neutral-500">Sem WhatsApp no cadastro</p>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={jaFalei} disabled={ocupado} className="flex items-center justify-center gap-1.5 rounded-xl border border-neutral-200 px-3 py-2.5 text-sm text-neutral-700 disabled:opacity-60">
                    <Check size={15} /> Já falei
                  </button>
                  <button onClick={pular} disabled={ocupado} className="flex items-center justify-center gap-1.5 rounded-xl border border-neutral-200 px-3 py-2.5 text-sm text-neutral-700 disabled:opacity-60">
                    <SkipForward size={15} /> Pular
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-center">
              <CircleCheck className="mx-auto text-emerald-600" size={28} />
              <p className="mt-2 text-sm font-semibold text-emerald-900">
                {pulados.size ? `Fila terminada (${pulados.size} ${pulados.size === 1 ? "pulada" : "puladas"}).` : "Todas chamadas."}
              </p>
              <p className="mt-1 text-xs text-emerald-800">O Cérebro mede o resultado em 30 dias: quem marcou atendimento e quanto rendeu.</p>
              {podeMarcarFeito && (
                <button
                  onClick={() => {
                    onMarcarFeito();
                    avisar("Insight marcado como feito.");
                    onFechar();
                  }}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white"
                >
                  <Check size={15} /> Marcar o insight como feito
                </button>
              )}
              {pulados.size > 0 && (
                <button onClick={() => setPulados(new Set())} className="mt-2 block w-full text-xs font-medium text-emerald-800 underline">
                  Voltar às puladas
                </button>
              )}
            </div>
          )}

          <div>
            <p className="mb-1.5 text-xs font-semibold text-neutral-500">Todas do insight</p>
            <div className="divide-y divide-neutral-100 rounded-2xl border border-neutral-200">
              {clientes.map((c) => {
                const feito = !!contatos[c.id];
                return (
                  <button
                    key={c.id}
                    disabled={feito}
                    onClick={() => setEscolhida(c.id)}
                    className={`flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-sm ${atual?.id === c.id ? "bg-brand-teal/10" : ""}`}
                  >
                    <span className={`truncate ${feito ? "text-neutral-400" : "text-neutral-800"}`}>{nomeCurto(c)}</span>
                    {feito ? (
                      <span className="flex items-center gap-1 text-xs text-emerald-700">
                        <Check size={13} /> chamada
                      </span>
                    ) : pulados.has(c.id) ? (
                      <span className="text-xs text-neutral-400">pulada</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
