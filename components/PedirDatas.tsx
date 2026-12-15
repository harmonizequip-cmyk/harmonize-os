"use client";

// "Quero alugar" no portal da cliente (05/12/2026, pedido do dono): ela marca as
// datas em que quer o HIPRO e manda o pedido; o dono recebe no celular e responde
// no WhatsApp. A agenda não é pública: aqui ela não vê se a data está livre.
// Grava por pedir_datas (com o login dela) e depois pede o aviso à função
// cadastro-cliente. Com `demo` (prévia do dono) nada é enviado.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CalendarHeart, CheckCircle2, Clock3, Loader2, MessageCircle, Send, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { avisar, confirmar } from "@/components/Dialogos";
import EscolherDatasInteresse from "@/components/EscolherDatasInteresse";
import AvisoNaoReserva from "@/components/AvisoNaoReserva";
import { rotuloDataCurta } from "@/lib/datas-interesse";
import { MESES_PEDIDO_PORTAL, ordenarPedidos, prazoDoPedidoLivre, rotuloPedidoParaCliente, type PedidoData } from "@/lib/pedidos-data";
import { PRAZO_HORAS, textoDataHora } from "@/lib/fila-datas";

const MSG_FALTA_SQL = "Ainda não dá para mandar pedidos por aqui. Fale com a Harmonize no WhatsApp.";

function dataHora(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}

export default function PedirDatas({
  hoje,
  pedidos,
  erro,
  demo = false,
}: {
  hoje: string;
  pedidos: PedidoData[];
  erro?: string | null;
  demo?: boolean;
}) {
  const router = useRouter();
  const [datas, setDatas] = useState<string[]>([]);
  const [obs, setObs] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [enviado, setEnviado] = useState(false);
  const [cancelando, setCancelando] = useState<string | null>(null);
  const [agora] = useState(() => new Date().toISOString());
  // Janela "não é reserva" antes de enviar e depois de enviado (15/12/2026, pedido do dono).
  const [aviso, setAviso] = useState<{ modo: "antes" | "depois"; datas: string[] } | null>(null);
  const lista = ordenarPedidos(pedidos);
  // Datas dos pedidos que ela ainda não cancelou contam no limite de 3 por mês.
  const jaPedidas = [...new Set(pedidos.filter((p) => p.status !== "cancelado").flatMap((p) => p.datas).filter((d) => d > hoje))];

  async function enviar() {
    if (datas.length === 0) return avisar("Marque pelo menos uma data.", "erro");
    const enviadas = [...datas];
    if (demo) {
      setEnviado(true);
      setDatas([]);
      setObs("");
      setAviso({ modo: "depois", datas: enviadas });
      return;
    }
    setEnviando(true);
    const supabase = createClient();
    const { error } = await supabase.rpc("pedir_datas", { p_datas: datas, p_observacao: obs.trim() || null });
    if (error) {
      setEnviando(false);
      const falta = /pedir_datas|function|does not exist|schema cache/i.test(error.message);
      return avisar(falta ? MSG_FALTA_SQL : error.message, "erro");
    }
    // O aviso no celular do dono: se falhar, o pedido já está gravado e aparece para ele na Agenda.
    await supabase.functions.invoke("cadastro-cliente", { body: { acao: "pedido-datas" } }).catch(() => null);
    setEnviando(false);
    setEnviado(true);
    setDatas([]);
    setObs("");
    setAviso({ modo: "depois", datas: enviadas });
    router.refresh();
  }

  async function cancelar(id: string) {
    if (demo) return avisar("Na prévia nada é gravado.", "info");
    const ok = await confirmar({ titulo: "Cancelar este pedido?", texto: "A Harmonize deixa de considerar estas datas para você.", confirmar: "Cancelar pedido", cancelar: "Voltar", perigo: true });
    if (!ok) return;
    setCancelando(id);
    const { error } = await createClient().rpc("cancelar_pedido_data", { p_id: id });
    setCancelando(null);
    if (error) return avisar(error.message, "erro");
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <section className="cartao space-y-3 p-4">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-brand-teal/10 text-brand-teal-dark">
            <CalendarHeart size={20} />
          </span>
          <div className="min-w-0">
            <h1 className="text-base font-bold text-neutral-900">Quero alugar o HIPRO</h1>
            <p className="text-sm text-neutral-600">
              Marque as datas em que você gostaria de alugar. A Harmonize recebe na hora e responde no seu WhatsApp se a data está livre ou com outras opções.
            </p>
          </div>
        </div>

        <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle size={17} className="mt-0.5 flex-shrink-0" />
          <p>
            <strong>Isto é um pedido de interesse, não é reserva.</strong> A data só fica sua quando a Harmonize confirmar no WhatsApp e ela aparecer em
            &ldquo;Minhas reservas&rdquo;. Se mais de uma pessoa pedir a mesma data, a preferência é de quem pediu primeiro.{" "}
            <strong>Quando a Harmonize avisar que a data está livre, você tem {PRAZO_HORAS} horas para pagar a taxa de reserva.</strong> Sem o pagamento nesse prazo, a data passa para a próxima pessoa da fila.
          </p>
        </div>

        {enviado ? (
          <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3">
            <p className="flex items-center gap-2 text-sm font-semibold text-emerald-800">
              <CheckCircle2 size={17} /> Pedido enviado!
            </p>
            <p className="text-sm text-emerald-900">
              {demo ? "Na prévia nada é enviado." : "A Harmonize já recebeu e vai te responder no WhatsApp. Lembre: ainda não é reserva. A data só fica garantida quando aparecer em \u201cMinhas reservas\u201d."}
            </p>
            <button onClick={() => setEnviado(false)} className="min-h-10 text-sm font-semibold text-emerald-800 underline">
              Pedir outras datas
            </button>
          </div>
        ) : (
          <>
            <EscolherDatasInteresse hoje={hoje} valor={datas} onChange={setDatas} mesesAFrente={MESES_PEDIDO_PORTAL} jaPedidas={jaPedidas} />
            <label className="block">
              <span className="text-xs font-semibold text-neutral-600">Observação (opcional)</span>
              <textarea
                value={obs}
                onChange={(e) => setObs(e.target.value.slice(0, 300))}
                rows={2}
                placeholder="Ex.: prefiro de manhã, vai ser em Patos, tenho 6 pacientes"
                className="mt-1 w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm"
              />
            </label>
            <button
              onClick={() => (datas.length === 0 ? avisar("Marque pelo menos uma data.", "erro") : setAviso({ modo: "antes", datas: [...datas] }))}
              disabled={enviando || datas.length === 0}
              className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand-gradient px-4 text-sm font-bold text-white disabled:opacity-50"
            >
              {enviando ? <Loader2 size={17} className="animate-spin" /> : <Send size={17} />}
              {datas.length > 1 ? `Enviar pedido de interesse (${datas.length} datas)` : "Enviar pedido de interesse"}
            </button>
          </>
        )}
      </section>

      <section className="cartao space-y-2 p-4">
        <h2 className="text-sm font-bold text-neutral-900">Meus pedidos de interesse</h2>
        <p className="text-xs text-neutral-500">Pedido não é reserva. Suas reservas ficam em &ldquo;Minhas reservas&rdquo;.</p>
        {erro && <p className="text-sm text-rose-700">{erro}</p>}
        {!erro && lista.length === 0 && <p className="text-sm text-neutral-500">Você ainda não pediu nenhuma data por aqui.</p>}
        {lista.map((p) => (
          <div key={p.id} className={`rounded-xl border p-3 ${p.status === "aberto" ? "border-brand-teal/40 bg-brand-teal/5" : "border-neutral-200"}`}>
            <div className="flex flex-wrap gap-1.5">
              {p.datas.map((d) => (
                <span key={d} className={`rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${p.status === "cancelado" ? "bg-neutral-100 text-neutral-400 line-through" : "bg-white text-neutral-800 ring-1 ring-neutral-200"}`}>
                  {rotuloDataCurta(d)}
                </span>
              ))}
            </div>
            {p.observacao && <p className="mt-1.5 text-xs text-neutral-600">&ldquo;{p.observacao}&rdquo;</p>}
            {(() => {
              const prazo = prazoDoPedidoLivre(p, agora);
              if (!prazo) return null;
              return prazo.vencido ? (
                <p className="mt-2 rounded-lg bg-rose-50 px-2.5 py-2 text-xs font-semibold text-rose-700">
                  O prazo de {PRAZO_HORAS} horas acabou em {textoDataHora(prazo.ate)} e a data pode ter passado para outra pessoa. Se a Harmonize combinou outro prazo com você, vale o combinado. Se ainda quiser, fale com ela no WhatsApp.
                </p>
              ) : (
                <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-amber-50 px-2.5 py-2 text-xs font-semibold text-amber-900">
                  <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
                  Data livre para você! Pague a taxa de reserva até {textoDataHora(prazo.ate)} para garantir. Depois disso, a data passa para a próxima pessoa da fila.
                </p>
              );
            })()}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-xs text-neutral-600">
                {p.status === "aberto" ? <Clock3 size={14} className="text-brand-teal-dark" /> : p.status === "respondido" ? <MessageCircle size={14} className="text-emerald-600" /> : <X size={14} />}
                {rotuloPedidoParaCliente(p)} · {dataHora(p.created_at)}
              </p>
              {p.status === "aberto" && (
                <button onClick={() => cancelar(p.id)} disabled={cancelando === p.id} className="min-h-9 text-xs font-semibold text-rose-600 disabled:opacity-50">
                  {cancelando === p.id ? "Cancelando..." : "Cancelar pedido"}
                </button>
              )}
            </div>
          </div>
        ))}
      </section>
      {aviso && (
        <AvisoNaoReserva
          modo={aviso.modo}
          datas={aviso.datas}
          enviando={enviando}
          onConfirmar={async () => {
            await enviar();
            setAviso((a) => (a?.modo === "antes" ? null : a));
          }}
          onFechar={() => setAviso(null)}
        />
      )}
    </div>
  );
}
