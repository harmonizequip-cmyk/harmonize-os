"use client";

// Ao marcar uma reserva (06/12/2026, pedido do dono): a cliente sai da fila
// das outras datas que tinha pedido. Se havia outras, pergunta se alguma deve
// continuar na fila de espera; o padrão é dar baixa em todas. Marcadas viram a
// anotação "Manter na fila de espera: ..." (lib/fila-datas.ts), que devolve a
// posição de antes. Montado no layout de (app).
//
// Quem estava atrás (15/12/2026, pedido do dono): as outras pessoas na fila do
// dia reservado aparecem em seguida, cada uma com "Oferecer outras datas"
// (Melhores datas com imagem e a mensagem "o dia que você pediu foi reservado")
// e "Já mandei", que grava "Ofereci outras datas no lugar do dia ...".

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarHeart, Check, ListOrdered } from "lucide-react";
import MelhoresDatasModal from "@/components/MelhoresDatasModal";
import { carregarFilaDatas } from "@/lib/carregar-fila-datas";
import { anotacaoOutrasDatas } from "@/lib/lista-espera";
import { createClient } from "@/lib/supabase/client";
import { avisar } from "@/components/Dialogos";
import { hojeLocal, somarDias } from "@/lib/period";
import { rotuloDataCurta } from "@/lib/datas-interesse";
import { anotacaoManterNaFila, datasNaFilaDaCliente, EVENTO_RESERVA_CRIADA, type AnotacaoFila, type ReservaFila } from "@/lib/fila-datas";

type Pergunta = { clientId: string; nome: string; datas: string[] };
type Outra = { clientId: string; nome: string; data: string; posicao: number; aindaUmLivre: boolean };

export default function ManterNaFilaHost() {
  const [pergunta, setPergunta] = useState<Pergunta | null>(null);
  const [marcadas, setMarcadas] = useState<Set<string>>(new Set());
  const [salvando, setSalvando] = useState(false);
  const [outras, setOutras] = useState<Outra[]>([]);
  const [feitas, setFeitas] = useState<Set<string>>(new Set());
  const [oferecer, setOferecer] = useState<Outra | null>(null);

  useEffect(() => {
    async function aoReservar(e: Event) {
      const d = (e as CustomEvent<{ clientId: string; nome: string; data: string; ate?: string | null }>).detail;
      if (!d?.clientId) return;
      const hoje = hojeLocal();
      const desde = `${somarDias(hoje, -180)}T00:00:00`;
      // Reservas de antes desta (a que acabou de ser criada fica de fora: 2 minutos de folga).
      const antesDe = new Date(Date.now() - 2 * 60 * 1000).toISOString();
      const supabase = createClient();
      const fimReserva = d.ate && d.ate > d.data ? d.ate : d.data;
      // Quem mais esperava por esse(s) dia(s). Erro aqui não atrapalha o resto.
      carregarFilaDatas(supabase, hoje)
        .then(({ datas }) => {
          const lista: Outra[] = [];
          for (const dn of datas) {
            if (dn.data < d.data || dn.data > fimReserva) continue;
            dn.fila.forEach((p, i) => {
              if (p.cliente.id === d.clientId) return;
              lista.push({
                clientId: p.cliente.id,
                nome: p.cliente.display_name || p.cliente.name || "Cliente",
                data: dn.data,
                posicao: i + 1,
                aindaUmLivre: dn.situacao.tipo === "um" || dn.situacao.tipo === "livre",
              });
            });
          }
          setFeitas(new Set());
          setOutras(lista);
        })
        .catch(() => {});
      const [an, rs] = await Promise.all([
        supabase
          .from("cliente_anotacoes")
          .select("client_id, texto, created_at, origem")
          .eq("client_id", d.clientId)
          .not("origem", "in", "(campanha,indicacao)")
          .gte("created_at", desde)
          .order("created_at")
          .limit(500),
        supabase
          .from("calendar_events")
          .select("client_id, created_at, date_start, date_end")
          .eq("client_id", d.clientId)
          .in("event_type", ["hipro_1", "hipro_2"])
          .neq("status", "cancelada")
          .gte("created_at", desde)
          .lt("created_at", antesDe),
      ]);
      if (an.error || rs.error) return;
      const fim = d.ate && d.ate > d.data ? d.ate : d.data;
      const reservadas: string[] = [];
      for (let x = d.data; x <= fim; x = somarDias(x, 1)) reservadas.push(x);
      const datas = datasNaFilaDaCliente(d.clientId, (an.data ?? []) as AnotacaoFila[], hoje, (rs.data ?? []) as ReservaFila[], reservadas);
      if (datas.length === 0) return;
      setMarcadas(new Set());
      setPergunta({ clientId: d.clientId, nome: d.nome, datas });
    }
    window.addEventListener(EVENTO_RESERVA_CRIADA, aoReservar);
    return () => window.removeEventListener(EVENTO_RESERVA_CRIADA, aoReservar);
  }, []);

  if (typeof document === "undefined") return null;
  if (oferecer)
    return <MelhoresDatasModal clienteId={oferecer.clientId} nome={oferecer.nome} dataPreenchida={oferecer.data} onClose={() => setOferecer(null)} />;
  if (!pergunta && outras.length > 0) return createPortal(painelOutras(), document.body);
  if (!pergunta) return null;

  async function jaMandei(o: Outra) {
    const { error } = await createClient().rpc("salvar_anotacao_cliente", {
      p_client_id: o.clientId,
      p_texto: anotacaoOutrasDatas(o.data),
      p_origem: "digitada",
    });
    if (error) return avisar(error.message, "erro");
    setFeitas((f) => new Set(f).add(`${o.clientId}|${o.data}`));
  }

  function painelOutras() {
    return (
      <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setOutras([])}>
        <div className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center gap-2">
            <CalendarHeart size={18} className="text-violet-600" />
            <h2 className="text-base font-semibold text-neutral-900">
              {outras.length === 1 ? "Outra pessoa queria este dia" : `Outras ${outras.length} pessoas queriam este dia`}
            </h2>
          </div>
          <p className="mt-1 text-sm text-neutral-600">
            Ofereça outras datas livres para elas não ficarem esperando. A mensagem já diz que o dia foi reservado por quem estava na frente.
          </p>
          <div className="mt-3 space-y-2">
            {outras.map((o) => {
              const chave = `${o.clientId}|${o.data}`;
              const feita = feitas.has(chave);
              return (
                <div key={chave} className="rounded-xl border border-neutral-200 p-3">
                  <p className="text-sm font-semibold text-neutral-900">
                    {o.posicao}ª · {o.nome}
                  </p>
                  <p className="text-xs capitalize text-neutral-500">pediu {rotuloDataCurta(o.data)}</p>
                  {o.aindaUmLivre && (
                    <p className="mt-1 text-xs text-amber-700">Ainda há um HIPRO livre neste dia: se der para atender, ela pode ficar com ele.</p>
                  )}
                  {feita ? (
                    <p className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                      <Check size={14} /> Anotado: outras datas oferecidas
                    </p>
                  ) : (
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        onClick={() => setOferecer(o)}
                        className="flex-1 rounded-xl bg-neutral-900 py-2 text-xs font-semibold text-white"
                      >
                        Oferecer outras datas
                      </button>
                      <button type="button" onClick={() => jaMandei(o)} className="rounded-xl border border-neutral-300 px-3 py-2 text-xs font-medium text-neutral-700">
                        Já mandei
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <button type="button" onClick={() => setOutras([])} className="mt-4 w-full rounded-xl border border-neutral-300 py-2.5 text-sm font-medium text-neutral-700">
            Fechar
          </button>
        </div>
      </div>
    );
  }

  async function confirmar() {
    if (!pergunta) return;
    if (marcadas.size === 0) {
      setPergunta(null);
      return;
    }
    setSalvando(true);
    const { error } = await createClient().rpc("salvar_anotacao_cliente", {
      p_client_id: pergunta.clientId,
      p_texto: anotacaoManterNaFila([...marcadas]),
      p_origem: "digitada",
    });
    setSalvando(false);
    if (error) return avisar(error.message, "erro");
    avisar(marcadas.size === 1 ? "Essa data continua na fila de espera." : "Essas datas continuam na fila de espera.");
    setPergunta(null);
  }

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setPergunta(null)}>
      <div className="w-full max-w-md rounded-t-2xl bg-white p-5 shadow-2xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <ListOrdered size={18} className="text-brand-teal-dark" />
          <h2 className="text-base font-semibold text-neutral-900">{pergunta.nome} tinha pedido outras datas</h2>
        </div>
        <p className="mt-1 text-sm text-neutral-600">
          Como ela já reservou, sai da fila destas datas. Quer manter alguma na fila de espera?
        </p>
        <div className="mt-3 space-y-2">
          {pergunta.datas.map((d) => (
            <label key={d} className="flex items-center gap-3 rounded-xl border border-neutral-200 px-3 py-2.5 text-sm">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={marcadas.has(d)}
                onChange={() =>
                  setMarcadas((m) => {
                    const n = new Set(m);
                    if (n.has(d)) n.delete(d);
                    else n.add(d);
                    return n;
                  })
                }
              />
              <span className="capitalize">{rotuloDataCurta(d)}</span>
            </label>
          ))}
        </div>
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={() => setPergunta(null)} className="flex-1 rounded-xl border border-neutral-300 py-2.5 text-sm font-medium text-neutral-700">
            Dar baixa em todas
          </button>
          <button
            type="button"
            disabled={salvando || marcadas.size === 0}
            onClick={confirmar}
            className="flex-1 rounded-xl bg-neutral-900 py-2.5 text-sm font-semibold text-white disabled:opacity-40"
          >
            {salvando ? "Salvando..." : "Manter as marcadas"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
