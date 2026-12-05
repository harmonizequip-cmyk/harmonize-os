"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarPlus, CalendarRange, CheckCircle2, Clock3, MapPin, MessageCircle, RotateCcw, XCircle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { avisar } from "@/components/Dialogos";
import { useSomenteLeitura } from "@/components/SomenteLeitura";
import { LinkCliente } from "@/components/Atalhos";
import MenuAtalhosCliente from "@/components/MenuAtalhosCliente";
import MelhoresDatasModal from "@/components/MelhoresDatasModal";
import ReservarHiproModal from "../ReservarHiproModal";
import { buildWhatsAppLink } from "@/lib/format";
import { saudacaoCurta } from "@/lib/saudacao";
import { rotuloDataCurta } from "@/lib/datas-interesse";
import {
  dataAtendivel,
  mensagemPedidoLivre,
  mensagemPedidoOutrasDatas,
  mensagemPedidoSemVaga,
  ordenarPedidos,
  rotuloSituacao,
  type PedidoData,
  type RespostaPedido,
  type SituacaoData,
} from "@/lib/pedidos-data";

export interface PedidoTela extends PedidoData {
  cliente: { id: string; name: string | null; display_name: string | null; treatment: string | null; whatsapp: string | null; city: string | null; state: string | null } | null;
  dias: { data: string; situacao: SituacaoData; ocupantes: string[] }[];
}

const COR: Record<SituacaoData["tipo"], string> = {
  livre: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  um: "bg-teal-50 text-teal-800 ring-teal-200",
  ocupado: "bg-rose-50 text-rose-800 ring-rose-200",
  bloqueado: "bg-neutral-100 text-neutral-600 ring-neutral-200",
  passou: "bg-neutral-100 text-neutral-400 ring-neutral-200",
};

const ROTULO_RESPOSTA: Record<RespostaPedido, string> = {
  disponivel: "data livre",
  outras_datas: "ofereci outras datas",
  sem_vaga: "ficou na espera",
};

function quando(iso: string) {
  return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}

export default function PedidosDataClient({
  pedidos,
  equipamentos,
  erro,
  destaque,
}: {
  pedidos: PedidoTela[];
  equipamentos: { id: string; code: string; name: string }[];
  erro: string | null;
  destaque: string | null;
}) {
  const router = useRouter();
  const somenteLeitura = useSomenteLeitura();
  const [salvando, setSalvando] = useState<string | null>(null);
  const [melhores, setMelhores] = useState<PedidoTela | null>(null);
  const [reservar, setReservar] = useState<{ pedido: PedidoTela; data: string; hipro: string | null } | null>(null);
  const lista = ordenarPedidos(pedidos);
  const abertos = lista.filter((p) => p.status === "aberto");
  const outros = lista.filter((p) => p.status !== "aberto");

  useEffect(() => {
    if (!destaque) return;
    document.getElementById(`pedido-${destaque}`)?.scrollIntoView({ block: "center" });
  }, [destaque]);

  async function responder(p: PedidoTela, resposta: RespostaPedido | null) {
    setSalvando(p.id);
    const { error } = await createClient().rpc("responder_pedido_data", { p_id: p.id, p_resposta: resposta });
    setSalvando(null);
    if (error) return avisar(/responder_pedido_data|does not exist|schema cache/i.test(error.message) ? "Falta rodar o SQL dos pedidos de data." : error.message, "erro");
    window.dispatchEvent(new Event("harmonize:pendencias-mudou"));
    router.refresh();
  }

  if (erro) return <p className="cartao p-4 text-sm text-rose-700">{erro}</p>;

  function cartao(p: PedidoTela) {
    const c = p.cliente;
    const nome = c?.display_name || c?.name || "Cliente";
    const saud = saudacaoCurta({ name: c?.name, treatment: c?.treatment, displayName: c?.display_name });
    const futuros = p.dias.filter((d) => d.situacao.tipo !== "passou");
    const livres = futuros.filter((d) => dataAtendivel(d.situacao)).map((d) => d.data);
    const ocupadas = futuros.filter((d) => !dataAtendivel(d.situacao)).map((d) => d.data);
    const respostas: { tipo: RespostaPedido; rotulo: string; texto: string; principal: boolean }[] = [];
    if (livres.length) respostas.push({ tipo: "disponivel", rotulo: livres.length === futuros.length ? "Responder: está livre" : "Responder: as livres", texto: mensagemPedidoLivre(saud, livres), principal: true });
    if (ocupadas.length) {
      respostas.push({ tipo: "outras_datas", rotulo: "Ocupada: oferecer outras", texto: mensagemPedidoOutrasDatas(saud, ocupadas), principal: !livres.length });
      respostas.push({ tipo: "sem_vaga", rotulo: "Ocupada: deixar na espera", texto: mensagemPedidoSemVaga(saud, ocupadas), principal: false });
    }
    const aberto = p.status === "aberto";
    return (
      <div id={`pedido-${p.id}`} className={`cartao space-y-3 p-4 ${destaque === p.id ? "ring-2 ring-brand-teal" : ""}`}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-bold text-neutral-900">
              <LinkCliente id={c?.id}>{nome}</LinkCliente>
            </p>
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-neutral-500">
              {c?.city && (
                <span className="inline-flex items-center gap-0.5">
                  <MapPin size={12} /> {c.city}
                  {c.state ? `/${c.state}` : ""}
                </span>
              )}
              <span>pediu em {quando(p.created_at)}</span>
            </p>
          </div>
          {c && <MenuAtalhosCliente clienteId={c.id} nome={c.name} nomeCurto={c.display_name} tratamento={c.treatment} whatsapp={c.whatsapp} />}
        </div>
        {p.observacao && <p className="rounded-lg bg-neutral-50 px-3 py-2 text-sm text-neutral-700">&ldquo;{p.observacao}&rdquo;</p>}

        <ul className="space-y-2">
          {p.dias.map((d) => (
            <li key={d.data} className="flex flex-wrap items-center gap-2">
              <span className="w-24 text-sm font-semibold capitalize text-neutral-900">{rotuloDataCurta(d.data)}</span>
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${COR[d.situacao.tipo]}`}>{rotuloSituacao(d.situacao)}</span>
              {aberto && !somenteLeitura && dataAtendivel(d.situacao) && c && (
                <button
                  onClick={() => setReservar({ pedido: p, data: d.data, hipro: d.situacao.tipo === "um" ? d.situacao.hipro : null })}
                  className="inline-flex min-h-9 items-center gap-1 rounded-full border border-brand-teal/40 px-3 text-xs font-semibold text-brand-teal-dark"
                >
                  <CalendarPlus size={14} /> Reservar
                </button>
              )}
              {d.ocupantes.length > 0 && <span className="w-full pl-[104px] text-xs text-neutral-500">{d.ocupantes.join(" · ")}</span>}
            </li>
          ))}
        </ul>

        {aberto && !somenteLeitura && (
          <div className="space-y-2 border-t border-neutral-100 pt-3">
            {!c?.whatsapp && <p className="text-xs text-amber-700">Sem WhatsApp no cadastro: os botões só marcam como respondido.</p>}
            <div className="grid gap-2 sm:grid-cols-2">
              {respostas.map((r) => {
                const link = buildWhatsAppLink(c?.whatsapp, r.texto);
                const classe = `flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-semibold ${
                  r.principal ? "bg-[#25D366] text-white" : "border border-neutral-300 text-neutral-700"
                } ${salvando === p.id ? "opacity-50" : ""}`;
                return link ? (
                  <a
                    key={r.tipo}
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-conversa-cliente={c?.id}
                    data-conversa-nome={nome}
                    data-conversa-origem="agenda"
                    onClick={() => responder(p, r.tipo)}
                    className={classe}
                  >
                    <MessageCircle size={16} /> {r.rotulo}
                  </a>
                ) : (
                  <button key={r.tipo} onClick={() => responder(p, r.tipo)} disabled={salvando === p.id} className={classe}>
                    <CheckCircle2 size={16} /> {r.rotulo}
                  </button>
                );
              })}
            </div>
            {c && (
              <button onClick={() => setMelhores(p)} className="inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-brand-teal-dark">
                <CalendarRange size={16} /> Melhores datas para {nome} (imagem)
              </button>
            )}
            <p className="text-[11px] text-neutral-400">Tocar numa resposta abre o WhatsApp com a mensagem pronta e tira o pedido da lista de espera.</p>
          </div>
        )}
        {!aberto && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-100 pt-2 text-xs text-neutral-500">
            <span className="inline-flex items-center gap-1">
              {p.status === "cancelado" ? (
                <>
                  <XCircle size={14} /> A cliente cancelou
                </>
              ) : (
                <>
                  <CheckCircle2 size={14} className="text-emerald-600" /> Respondido{p.resposta ? `: ${ROTULO_RESPOSTA[p.resposta]}` : ""}
                  {p.respondido_em ? ` em ${quando(p.respondido_em)}` : ""}
                </>
              )}
            </span>
            {p.status === "respondido" && !somenteLeitura && (
              <button onClick={() => responder(p, null)} disabled={salvando === p.id} className="inline-flex min-h-9 items-center gap-1 font-semibold text-neutral-600">
                <RotateCcw size={13} /> Reabrir
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const equipOrdenados = (hipro: string | null) => (hipro ? [...equipamentos].sort((a, b) => (a.code === hipro ? -1 : b.code === hipro ? 1 : 0)) : equipamentos);

  return (
    <div className="space-y-4">
      <section className="space-y-3">
        <h2 className="flex items-center gap-1.5 text-sm font-bold text-neutral-900">
          <Clock3 size={16} className="text-brand-teal-dark" /> Esperando resposta ({abertos.length})
        </h2>
        {abertos.length === 0 && <p className="cartao p-4 text-sm text-neutral-500">Nenhum pedido esperando. Quando uma cliente pedir uma data pelo portal, você recebe o aviso no celular e ele aparece aqui.</p>}
        {abertos.map((p) => (
          <div key={p.id}>{cartao(p)}</div>
        ))}
      </section>
      {outros.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-bold text-neutral-900">Respondidos e cancelados (últimos 45 dias)</h2>
          {outros.map((p) => (
            <div key={p.id}>{cartao(p)}</div>
          ))}
        </section>
      )}
      {melhores?.cliente && <MelhoresDatasModal clienteId={melhores.cliente.id} nome={melhores.cliente.display_name || melhores.cliente.name} onClose={() => setMelhores(null)} />}
      {reservar?.pedido.cliente && (
        <ReservarHiproModal
          clients={[]}
          equipments={equipOrdenados(reservar.hipro)}
          defaultDate={reservar.data}
          fixedClientId={reservar.pedido.cliente.id}
          fixedClientName={reservar.pedido.cliente.name ?? undefined}
          onClose={() => setReservar(null)}
          onCreated={() => {
            setReservar(null);
            avisar("Reserva criada. Agora responda à cliente no WhatsApp.");
            router.refresh();
          }}
        />
      )}
    </div>
  );
}
