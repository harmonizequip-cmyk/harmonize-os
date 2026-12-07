"use client";

// Perguntas depois da conversa (03/12/2026, pedido do dono). Quando o dono abre o
// WhatsApp de uma cliente por um botão marcado (marcarConversaAberta ou o atributo
// data-conversa-cliente), a cliente entra na lista do aparelho e, desde 07/12/2026
// (pedido do dono: na hora ela ainda não respondeu), a pergunta aparece na primeira
// abertura do app no DIA SEGUINTE, a partir das 6 h, uma cliente por vez: como
// ficou, o que travou, onde parou e quando voltar a falar. "Perguntar amanhã" adia
// aquela cliente; X fecha até a próxima abertura do app. Tudo opcional menos o resultado; "Pular"
// fecha sem gravar. Grava por registrar_conversa (anotação, tarefa do próximo passo e
// o painel "Onde as conversas travam" do Cérebro). Montado no layout de (app), fora
// da visualização. Regras em lib/registro-conversa.ts.

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { Clock, MessageCircle, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { hojeLocal, somarDias } from "@/lib/period";
import { avisar } from "@/components/Dialogos";
import { EVENTO_PENDENCIAS } from "@/components/SinoAvisos";
import {
  ETAPAS,
  EVENTO_REGISTRAR_CONVERSA,
  MSG_FALTA_SQL_CONVERSA,
  OBJECOES,
  RESULTADOS,
  SEM_TRAVA,
  diasSugeridos,
  faltaSqlConversa,
  adiarPendente,
  guardarPendentes,
  lerPendentesDoAparelho,
  marcarConversaAberta,
  paraPerguntar,
  quandoFoiAberta,
  semJaRegistradas,
  type ConversaPendente,
  type Etapa,
  type Objecao,
  type OrigemConversa,
  type Resultado,
} from "@/lib/registro-conversa";

interface Alvo {
  clientId: string;
  nome: string;
  origem: OrigemConversa;
  /** Veio da lista do dia anterior: quando o WhatsApp foi aberto. */
  abertaEm?: number;
}

const CHAVE_DISPENSADAS = "harmonize-conversas-dispensadas";

export const EVENTO_CONVERSA_REGISTRADA = "harmonize:conversa-registrada";

/** Tira a cliente da lista do aparelho (respondida ou pulada). */
function tirarDaLista(clientId: string) {
  guardarPendentes(lerPendentesDoAparelho().filter((p) => p.clientId !== clientId));
}

function Chip({ ativo, onClick, children }: { ativo: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full border px-3 py-1.5 text-[13px] font-medium transition ${
        ativo ? "border-brand-teal bg-brand-teal text-white" : "border-neutral-200 bg-white text-neutral-700 hover:border-brand-teal"
      }`}
    >
      {children}
    </button>
  );
}

export default function RegistroConversaHost() {
  const pathname = usePathname();
  const router = useRouter();
  const [alvo, setAlvo] = useState<Alvo | null>(null);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [objecoes, setObjecoes] = useState<Objecao[]>([]);
  const [etapa, setEtapa] = useState<Etapa | null>(null);
  const [proximo, setProximo] = useState("");
  const [proximoMexido, setProximoMexido] = useState(false);
  const [obs, setObs] = useState("");
  const [salvando, setSalvando] = useState(false);
  // Sem o SQL rodado não pergunta (não teria onde gravar).
  const [pronto, setPronto] = useState<boolean | null>(null);

  useEffect(() => {
    let vivo = true;
    createClient()
      .from("conversas_registro")
      .select("id", { head: true, count: "exact" })
      .limit(1)
      .then(({ error }) => {
        if (!vivo) return;
        const semTabela =
          !!error && (error.code === "42P01" || error.code === "PGRST205" || /does not exist|could not find the table/i.test(error.message ?? ""));
        setPronto(!semTabela);
      });
    return () => {
      vivo = false;
    };
  }, []);

  const abrir = useCallback((a: Alvo) => {
    setAlvo(a);
    setResultado(null);
    setObjecoes([]);
    setEtapa(null);
    setProximo("");
    setProximoMexido(false);
    setObs("");
  }, []);

  // Fila das conversas do dia anterior (uma cliente por vez).
  const [fila, setFila] = useState<ConversaPendente[]>([]);
  const conferindo = useRef(false);

  const proxima = useCallback(
    (lista: ConversaPendente[]) => {
      setFila(lista);
      if (lista.length) {
        const p = lista[0];
        abrir({ clientId: p.clientId, nome: p.nome, origem: p.origem, abertaEm: p.abertaEm });
      } else setAlvo(null);
    },
    [abrir]
  );

  // Abertura do app (ou volta a ele): pergunta as conversas de antes de hoje.
  const conferir = useCallback(async () => {
    if (!pronto || document.visibilityState !== "visible" || conferindo.current || alvo) return;
    if (window.location.pathname.startsWith("/pessoal")) return;
    try {
      if (sessionStorage.getItem(CHAVE_DISPENSADAS)) return;
    } catch {
      return;
    }
    const agora = Date.now();
    const todas = lerPendentesDoAparelho(agora);
    guardarPendentes(todas);
    const perguntar = paraPerguntar(todas, agora);
    if (!perguntar.length) return;
    conferindo.current = true;
    try {
      // Quem já teve a conversa registrada depois (pela ficha, por exemplo) sai da lista.
      const desde = new Date(Math.min(...perguntar.map((p) => p.abertaEm))).toISOString();
      const { data, error } = await createClient()
        .from("conversas_registro")
        .select("client_id, created_at")
        .in("client_id", perguntar.map((p) => p.clientId))
        .gte("created_at", desde);
      const restantes = error ? perguntar : semJaRegistradas(perguntar, (data ?? []) as { client_id: string; created_at: string }[]);
      if (!error) {
        const tirar = new Set(perguntar.filter((p) => !restantes.includes(p)).map((p) => p.clientId));
        if (tirar.size) guardarPendentes(lerPendentesDoAparelho().filter((p) => !tirar.has(p.clientId)));
      }
      if (restantes.length) proxima(restantes);
    } finally {
      conferindo.current = false;
    }
  }, [alvo, pronto, proxima]);

  /** Fecha a pergunta atual e segue para a próxima da fila. */
  function seguir(acao: "respondida" | "pular" | "amanha") {
    if (!alvo) return;
    if (alvo.abertaEm) {
      if (acao === "amanha") guardarPendentes(adiarPendente(lerPendentesDoAparelho(), alvo.clientId, Date.now()));
      else tirarDaLista(alvo.clientId);
      proxima(fila.filter((p) => p.clientId !== alvo.clientId));
    } else {
      if (acao === "respondida") tirarDaLista(alvo.clientId);
      setAlvo(null);
    }
  }

  function dispensar() {
    try {
      sessionStorage.setItem(CHAVE_DISPENSADAS, "1");
    } catch {
      // sem armazenamento da aba
    }
    setFila([]);
    setAlvo(null);
  }

  useEffect(() => {
    // Botões marcados com data-conversa-cliente (links do WhatsApp na tela).
    function noClique(e: MouseEvent) {
      const el = (e.target as HTMLElement | null)?.closest?.("[data-conversa-cliente]") as HTMLElement | null;
      if (!el) return;
      marcarConversaAberta({
        clientId: el.dataset.conversaCliente,
        nome: el.dataset.conversaNome,
        origem: (el.dataset.conversaOrigem as OrigemConversa) || "manual",
      });
    }
    function registrar(e: Event) {
      const d = (e as CustomEvent<Alvo>).detail;
      if (d?.clientId) abrir(d);
    }
    document.addEventListener("click", noClique, true);
    document.addEventListener("visibilitychange", conferir);
    window.addEventListener("focus", conferir);
    window.addEventListener(EVENTO_REGISTRAR_CONVERSA, registrar);
    conferir();
    return () => {
      document.removeEventListener("click", noClique, true);
      document.removeEventListener("visibilitychange", conferir);
      window.removeEventListener("focus", conferir);
      window.removeEventListener(EVENTO_REGISTRAR_CONVERSA, registrar);
    };
  }, [abrir, conferir]);

  // Não pergunta no Pessoal.
  useEffect(() => {
    if (pathname?.startsWith("/pessoal")) setAlvo(null);
  }, [pathname]);

  if (!alvo || pathname?.startsWith("/pessoal")) return null;

  const hoje = hojeLocal();
  const mostraTrava = resultado !== null && !SEM_TRAVA.includes(resultado);

  function escolherResultado(r: Resultado) {
    setResultado(r);
    if (SEM_TRAVA.includes(r)) setObjecoes([]);
    if (!proximoMexido) {
      const d = diasSugeridos(r);
      setProximo(d === null ? "" : somarDias(hoje, d));
    }
  }

  async function salvar() {
    if (!alvo || !resultado) return;
    setSalvando(true);
    const { error } = await createClient().rpc("registrar_conversa", {
      p_client_id: alvo.clientId,
      p_resultado: resultado,
      p_objecoes: objecoes,
      p_etapa: etapa,
      p_proximo_passo: proximo || null,
      p_observacao: obs.trim() || null,
      p_origem: alvo.origem,
    });
    setSalvando(false);
    if (error) {
      avisar(faltaSqlConversa(error.message) ? MSG_FALTA_SQL_CONVERSA : error.message || "Não consegui salvar. Tente de novo.", "erro");
      return;
    }
    avisar(proximo ? "Conversa registrada e próximo passo na agenda de tarefas." : "Conversa registrada.");
    window.dispatchEvent(new CustomEvent(EVENTO_CONVERSA_REGISTRADA, { detail: { clientId: alvo.clientId } }));
    window.dispatchEvent(new Event(EVENTO_PENDENCIAS));
    seguir("respondida");
    router.refresh();
  }

  return createPortal(
    <div className="fixed inset-0 z-[85] flex items-end justify-center bg-black/40 sm:items-center" onClick={() => (alvo.abertaEm ? dispensar() : setAlvo(null))}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="flex items-center gap-2 text-base font-bold text-neutral-900">
              <MessageCircle size={18} className="text-brand-teal-dark" /> Como foi a conversa?
            </p>
            {alvo.nome && <p className="mt-0.5 text-[13px] text-neutral-500">com {alvo.nome}</p>}
            {alvo.abertaEm && (
              <p className="mt-1 flex items-center gap-1 text-[12px] text-neutral-500">
                <Clock size={12} /> Você abriu o WhatsApp dela {quandoFoiAberta(alvo.abertaEm, Date.now())}
                {fila.length > 1 ? ` · 1 de ${fila.length}` : ""}
              </p>
            )}
          </div>
          <button onClick={() => (alvo.abertaEm ? dispensar() : setAlvo(null))} aria-label="Fechar" className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100">
            <X size={18} />
          </button>
        </div>

        <p className="mt-4 text-[12px] font-semibold uppercase tracking-wide text-neutral-500">Como ficou</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {RESULTADOS.map((r) => (
            <Chip key={r.id} ativo={resultado === r.id} onClick={() => escolherResultado(r.id)}>
              {r.rotulo}
            </Chip>
          ))}
        </div>

        {mostraTrava && (
          <>
            <p className="mt-4 text-[12px] font-semibold uppercase tracking-wide text-neutral-500">O que travou (pode marcar mais de um)</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {OBJECOES.map((o) => (
                <Chip
                  key={o.id}
                  ativo={objecoes.includes(o.id)}
                  onClick={() => setObjecoes((l) => (l.includes(o.id) ? l.filter((x) => x !== o.id) : [...l, o.id]))}
                >
                  {o.rotulo}
                </Chip>
              ))}
            </div>
          </>
        )}

        {resultado && (
          <>
            <p className="mt-4 text-[12px] font-semibold uppercase tracking-wide text-neutral-500">
              {resultado === "agendou" ? "Em que ponto fechou" : "Onde parou"}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {ETAPAS.map((e) => (
                <Chip key={e.id} ativo={etapa === e.id} onClick={() => setEtapa(etapa === e.id ? null : e.id)}>
                  {e.rotulo}
                </Chip>
              ))}
            </div>

            <p className="mt-4 text-[12px] font-semibold uppercase tracking-wide text-neutral-500">Voltar a falar em</p>
            <div className="mt-2 flex items-center gap-2">
              <input
                type="date"
                min={hoje}
                value={proximo}
                onChange={(e) => {
                  setProximo(e.target.value);
                  setProximoMexido(true);
                }}
                className="min-h-11 flex-1 rounded-2xl border border-neutral-200 px-3 text-sm"
              />
              {proximo && (
                <button
                  type="button"
                  onClick={() => {
                    setProximo("");
                    setProximoMexido(true);
                  }}
                  className="rounded-2xl border border-neutral-200 px-3 py-2.5 text-[13px] text-neutral-600"
                >
                  Sem data
                </button>
              )}
            </div>
            <p className="mt-1 text-[11.5px] text-neutral-500">Com data, vira tarefa para você não esquecer.</p>

            <textarea
              value={obs}
              onChange={(e) => setObs(e.target.value.slice(0, 1000))}
              rows={2}
              placeholder="Observação (opcional)"
              className="mt-4 w-full rounded-2xl border border-neutral-200 p-3 text-sm"
            />
          </>
        )}

        <div className="mt-4 flex gap-2">
          <button
            onClick={salvar}
            disabled={!resultado || salvando}
            className="flex min-h-12 flex-1 items-center justify-center rounded-2xl bg-neutral-900 px-4 text-sm font-semibold text-white disabled:opacity-40"
          >
            {salvando ? "Salvando..." : "Salvar"}
          </button>
          <button onClick={() => seguir("pular")} className="min-h-12 rounded-2xl border border-neutral-200 px-4 text-sm text-neutral-700">
            Pular
          </button>
        </div>
        {alvo.abertaEm && (
          <button onClick={() => seguir("amanha")} className="mt-2 w-full py-2 text-[13px] font-medium text-brand-teal-dark">
            Ela ainda não respondeu: perguntar amanhã
          </button>
        )}
      </div>
    </div>,
    document.body
  );
}
