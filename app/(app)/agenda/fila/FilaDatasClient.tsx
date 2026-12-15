"use client";

// Fila de datas (06/12/2026, pedido do dono): cada data pedida, com quem pediu
// em ordem de chegada (1ª tem a preferência). Na vez: a primeira da fila.
// Quem saiu por ter reservado outra data pode voltar à mão ("Pôr de volta").

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlarmClock, AlertTriangle, BellRing, CalendarHeart, CalendarPlus, CalendarSearch, Clock3, MessageCircle, RotateCcw, Star, UserMinus, Users, X } from "lucide-react";
import MelhoresDatasModal from "@/components/MelhoresDatasModal";
import { createClient } from "@/lib/supabase/client";
import { avisar, confirmar } from "@/components/Dialogos";
import { useSomenteLeitura } from "@/components/SomenteLeitura";
import { LinkCliente } from "@/components/Atalhos";
import MenuAtalhosCliente from "@/components/MenuAtalhosCliente";
import AcoesPrazo from "@/components/AcoesPrazo";
import type { ClienteFila, DataNaFila, PessoaFila } from "@/lib/carregar-fila-datas";
import { abrirAnotarInteresse, alertasDaFila, anotacaoAvisoListaEspera, anotacaoDisputa, anotacaoOutrasDatas, DIAS_CHEGANDO, mensagemListaEspera, mensagemOutraInteressada, mensagemOutrasDatas } from "@/lib/lista-espera";
import { somarDias } from "@/lib/period";
import type { PrazoComCliente } from "@/lib/carregar-prazos";
import { textoHoras } from "@/lib/fila-datas";
import { anotacaoTirarDaFila, datasDaCliente, filaPorCliente, mensagemConfirmarDatas, mensagemConfirmarDatasSimples } from "@/lib/tirar-da-fila";
import ReservarHiproModal from "../ReservarHiproModal";
import { buildWhatsAppLink } from "@/lib/format";
import { saudacaoCurta } from "@/lib/saudacao";
import { rotuloDataCurta } from "@/lib/datas-interesse";
import { dataAtendivel, rotuloSituacao } from "@/lib/pedidos-data";
import { anotacaoManterNaFila, anotacaoOferta, mensagemDataNaFila, posicao, PRAZO_HORAS, rotuloOrigemPedido, textoDataHora } from "@/lib/fila-datas";

type Cli = ClienteFila;
type Pessoa = PessoaFila;
export type { DataNaFila };

const COR: Record<string, string> = {
  livre: "bg-emerald-100 text-emerald-800",
  um: "bg-amber-100 text-amber-800",
  ocupado: "bg-rose-100 text-rose-700",
  bloqueado: "bg-neutral-200 text-neutral-700",
  passou: "bg-neutral-200 text-neutral-600",
};

function quando(iso: string) {
  const d = new Date(iso);
  return `${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" })} às ${d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" })}`;
}

function nomeDe(c: Cli) {
  return c.display_name || c.name || "Sem nome";
}

export default function FilaDatasClient({
  datas,
  passadas = [],
  equipamentos,
  erro,
  hoje,
  prazos = [],
  taxa = null,
}: {
  passadas?: DataNaFila[];
  taxa?: number | null;
  prazos?: PrazoComCliente[];
  datas: DataNaFila[];
  equipamentos: { id: string; code: string; name: string }[];
  erro: string | null;
  hoje: string;
}) {
  const router = useRouter();
  const somenteLeitura = useSomenteLeitura();
  const [reservar, setReservar] = useState<{ data: string; cliente: Cli; hipro: string | null } | null>(null);
  const [voltando, setVoltando] = useState<string | null>(null);
  const [melhores, setMelhores] = useState<Cli | null>(null);
  const [tirar, setTirar] = useState<{ clientId: string; data: string } | null>(null);
  const [tirando, setTirando] = useState(false);
  const [ver, setVer] = useState<"data" | "cliente">("data");

  async function confirmarTirar(p: Pessoa, lista: string[]) {
    const quais = lista.map((x) => `${x.slice(8, 10)}/${x.slice(5, 7)}`).join(", ");
    const ok = await confirmar({
      titulo: `Tirar ${nomeDe(p.cliente)} da fila?`,
      texto: `${lista.length === 1 ? "Data" : "Datas"}: ${quais}. Fica anotado na ficha dela e quem está atrás passa à frente.`,
      confirmar: "Tirar da fila",
      perigo: true,
    });
    if (ok) await tirarDaFila(p, lista);
  }

  // Tirar da fila (15/12/2026, pedido do dono): grava a anotação de desistência das datas escolhidas.
  async function tirarDaFila(p: Pessoa, lista: string[]) {
    setTirando(true);
    const { error } = await createClient().rpc("salvar_anotacao_cliente", { p_client_id: p.clientId, p_texto: anotacaoTirarDaFila(lista), p_origem: "digitada" });
    setTirando(false);
    if (error) return avisar(`Não consegui tirar da fila: ${error.message}`, "erro");
    setTirar(null);
    const quais = lista.length === 1 ? `do dia ${lista[0].slice(8, 10)}/${lista[0].slice(5, 7)}` : `de ${lista.length} datas`;
    avisar(`${nomeDe(p.cliente)} saiu da fila ${quais}. Se foi engano, apague a anotação "Desistiu da fila" na ficha dela e ela volta na mesma posição.`);
    router.refresh();
  }

  async function porDeVolta(p: Pessoa, data: string) {
    setVoltando(`${p.clientId}|${data}`);
    const { error } = await createClient().rpc("salvar_anotacao_cliente", { p_client_id: p.clientId, p_texto: anotacaoManterNaFila([data]), p_origem: "digitada" });
    setVoltando(null);
    if (error) return avisar(error.message, "erro");
    avisar(`${nomeDe(p.cliente)} voltou para a fila do dia ${data.slice(8, 10)}/${data.slice(5, 7)}, na posição de antes.`);
    router.refresh();
  }

  // Avisou que a data está livre: grava a oferta (começa o prazo de 48 horas). O link do WhatsApp abre normalmente.
  async function registrarOferta(p: Pessoa, data: string) {
    const { error } = await createClient().rpc("salvar_anotacao_cliente", { p_client_id: p.clientId, p_texto: anotacaoOferta(data), p_origem: "digitada" });
    if (error) return avisar(`Não consegui marcar o prazo: ${error.message}`, "erro");
    router.refresh();
  }

  // Salva as anotações ao tocar no WhatsApp (o link abre normalmente).
  async function anotar(clientId: string, textos: string[]) {
    const supabase = createClient();
    for (const t of textos) {
      const { error } = await supabase.rpc("salvar_anotacao_cliente", { p_client_id: clientId, p_texto: t, p_origem: "digitada" });
      if (error) return avisar(`Não consegui anotar: ${error.message}`, "erro");
    }
    router.refresh();
  }

  function saud(c: Cli) {
    return saudacaoCurta({ name: c.name, treatment: c.treatment, displayName: c.display_name });
  }

  function equipOrdenados(hipro: string | null) {
    return hipro ? [...equipamentos].sort((a, b) => (a.code === hipro ? -1 : b.code === hipro ? 1 : 0)) : equipamentos;
  }

  if (erro) return <p className="cartao p-4 text-sm text-rose-700">{erro}</p>;

  const botaoAnotar = (
    <button
      type="button"
      onClick={() => abrirAnotarInteresse()}
      className="flex w-full items-center justify-center gap-2 rounded-2xl bg-neutral-900 py-3 text-sm font-semibold text-white"
    >
      <CalendarHeart size={16} /> Anotar interesse em data
    </button>
  );

  const blocoPrazos = prazos.length > 0 && (
    <section id="prazos" className="scroll-mt-4 space-y-2 rounded-2xl border border-amber-300 bg-amber-50 p-4">
      <h2 className="flex items-center gap-2 text-sm font-bold text-amber-900">
        <AlarmClock size={16} /> Prazo acabando sem pagamento ({prazos.length})
      </h2>
      <p className="text-xs text-amber-900/80">Chame a cliente para saber se ela fica com a data. Se não ficar, passe para a próxima da fila.</p>
      {prazos.map((p) => (
        <div key={`${p.clientId}|${p.data}|${p.origem}`} className="rounded-xl bg-white p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-neutral-900">
                <LinkCliente id={p.clientId}>{p.cliente?.display_name || p.cliente?.name || "Cliente"}</LinkCliente>
              </p>
              <p className="text-xs capitalize text-neutral-600">
                {rotuloDataCurta(p.data)} · {p.origem === "pre_reserva" ? "pré-reserva, taxa não paga" : "data oferecida pela fila"}
              </p>
              <p className={`mt-1 text-xs font-semibold ${p.vencido ? "text-rose-700" : "text-amber-800"}`}>
                Prazo até {textoDataHora(p.prazoAte)} · {textoHoras(p.horas)}
              </p>
            </div>
            {p.eventId && (
              <a href={`/agenda?evento=${p.eventId}`} className="flex-shrink-0 text-xs font-semibold text-brand-teal-dark">
                Abrir na agenda
              </a>
            )}
          </div>
          <AcoesPrazo clienteId={p.clientId} cliente={p.cliente} data={p.data} prazoAte={p.prazoAte} vencido={p.vencido} />
        </div>
      ))}
    </section>
  );

  const alertas = alertasDaFila(
    datas.map((d) => ({ data: d.data, atende: dataAtendivel(d.situacao), fila: d.fila })),
    passadas,
    hoje,
    somarDias(hoje, DIAS_CHEGANDO)
  );
  const totalAlertas = alertas.liberadas.length + alertas.chegando.length + alertas.passaram.length;

  const linhaOutras = (p: Pessoa, data: string, passou: boolean) => {
    const link = buildWhatsAppLink(p.cliente.whatsapp, mensagemOutrasDatas({ saudacao: saud(p.cliente), data, passou }));
    return (
      <div key={`${p.clientId}|${data}`} className="rounded-xl bg-white p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-neutral-900">
              <LinkCliente id={p.clientId}>{nomeDe(p.cliente)}</LinkCliente>
            </p>
            <p className="text-xs capitalize text-neutral-600">
              {rotuloDataCurta(data)} · {passou ? "passou sem vaga" : "continua sem vaga"}
            </p>
          </div>
          <MenuAtalhosCliente clienteId={p.clientId} nome={nomeDe(p.cliente)} whatsapp={p.cliente.whatsapp} className="-mr-2 flex-shrink-0" />
        </div>
        {!somenteLeitura && (
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setMelhores(p.cliente)}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-neutral-300 py-2 text-xs font-semibold text-neutral-700"
            >
              <CalendarSearch size={14} /> Melhores datas
            </button>
            {link ? (
              <a
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => anotar(p.clientId, [anotacaoOutrasDatas(data)])}
                data-conversa-cliente={p.clientId}
                data-conversa-nome={nomeDe(p.cliente)}
                data-conversa-origem="agenda"
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-neutral-900 py-2 text-xs font-semibold text-white"
              >
                <MessageCircle size={14} /> Oferecer outras datas
              </a>
            ) : (
              <button type="button" onClick={() => anotar(p.clientId, [anotacaoOutrasDatas(data)])} className="flex-1 rounded-lg border border-neutral-300 py-2 text-xs font-semibold text-neutral-700">
                Sem WhatsApp: já ofereci por outro meio
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const blocoAlertas = totalAlertas > 0 && (
    <section id="avisos-fila" className="scroll-mt-4 space-y-2 rounded-2xl border border-brand-teal/40 bg-teal-50/60 p-4">
      <h2 className="flex items-center gap-2 text-sm font-bold text-neutral-900">
        <BellRing size={16} /> O que fazer agora ({totalAlertas})
      </h2>
      {alertas.liberadas.map(({ data, pessoa: p }) => {
        const link = buildWhatsAppLink(p.cliente.whatsapp, mensagemDataNaFila(saud(p.cliente), data, undefined, taxa));
        return (
          <div key={`lib|${data}`} className="rounded-xl bg-white p-3">
            <p className="text-sm font-semibold text-emerald-800">Dia {data.slice(8, 10)}/{data.slice(5, 7)} está livre</p>
            <p className="text-xs text-neutral-600">
              É a vez de <LinkCliente id={p.clientId}>{nomeDe(p.cliente)}</LinkCliente>, que pediu em {quando(p.pediuEm)}. Avise e ela tem {PRAZO_HORAS} horas para pagar a taxa.
            </p>
            {!somenteLeitura && (
              link ? (
                <a
                  href={link}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => registrarOferta(p, data)}
                  data-conversa-cliente={p.clientId}
                  data-conversa-nome={nomeDe(p.cliente)}
                  data-conversa-origem="agenda"
                  className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-brand-teal py-2 text-xs font-semibold text-white"
                >
                  <MessageCircle size={14} /> Avisar que está livre ({PRAZO_HORAS} h)
                </a>
              ) : (
                <button type="button" onClick={() => registrarOferta(p, data)} className="mt-2 w-full rounded-lg border border-neutral-300 py-2 text-xs font-semibold text-neutral-700">
                  Sem WhatsApp: já avisei por outro meio
                </button>
              )
            )}
          </div>
        );
      })}
      {alertas.chegando.length > 0 && (
        <p className="pt-1 text-xs font-semibold text-amber-900">Data chegando e continua sem vaga: ofereça outra antes que ela fique sem atendimento</p>
      )}
      {alertas.chegando.flatMap((d) => d.pessoas.map((p) => linhaOutras(p, d.data, false)))}
      {alertas.passaram.length > 0 && <p className="pt-1 text-xs font-semibold text-rose-800">Data que passou sem vaga: ofereça as próximas</p>}
      {alertas.passaram.flatMap((d) => d.pessoas.map((p) => linhaOutras(p, d.data, true)))}
    </section>
  );

  const modalMelhores = melhores && <MelhoresDatasModal clienteId={melhores.id} nome={nomeDe(melhores)} onClose={() => setMelhores(null)} />;

  if (datas.length === 0)
    return (
      <div className="space-y-3">
        {!somenteLeitura && botaoAnotar}
        {blocoAlertas}
        {modalMelhores}
        {prazos.length > 0 ? (
          blocoPrazos
        ) : totalAlertas > 0 ? null : (
          <p className="cartao p-6 text-center text-sm text-neutral-500">
            Ninguém pediu data ainda. Entram aqui os interesses anotados, os pedidos do portal e as datas do formulário.
          </p>
        )}
      </div>
    );

  return (
    <div className="space-y-3">
      {!somenteLeitura && botaoAnotar}
      {blocoAlertas}
      {modalMelhores}
      {blocoPrazos}
      <div className="flex rounded-2xl bg-neutral-100 p-1 text-sm font-semibold">
        {(["data", "cliente"] as const).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => setVer(v)}
            className={`flex-1 rounded-xl py-2 ${ver === v ? "bg-white text-neutral-900 shadow-sm" : "text-neutral-500"}`}
          >
            {v === "data" ? "Por data" : "Por cliente"}
          </button>
        ))}
      </div>
      {ver === "cliente" && (() => {
        const grupos = filaPorCliente(datas.filter((d) => d.fila.length > 0));
        if (grupos.length === 0) return <p className="cartao p-6 text-center text-sm text-neutral-500">Ninguém esperando data agora.</p>;
        return grupos.map((g) => {
          const p = g.pessoa;
          return (
            <section key={g.clientId} className="cartao space-y-2 p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-base font-bold text-neutral-900">
                    <LinkCliente id={g.clientId}>{nomeDe(p.cliente)}</LinkCliente>
                  </p>
                  <p className="text-xs text-neutral-500">
                    {g.datas.length} {g.datas.length === 1 ? "data" : "datas"} na fila · primeiro pedido em {quando(g.pediuEm)}
                    {p.cliente.city && <span className="capitalize"> · {p.cliente.city.toLowerCase()}</span>}
                  </p>
                </div>
                <MenuAtalhosCliente clienteId={g.clientId} nome={nomeDe(p.cliente)} whatsapp={p.cliente.whatsapp} className="-mr-2 flex-shrink-0" />
              </div>
              <ul className="space-y-1.5">
                {g.datas.map((x) => {
                  const linha = datas.find((d) => d.data === x.data)?.fila.find((q) => q.clientId === g.clientId);
                  return (
                    <li key={x.data} className="flex items-center gap-2 rounded-xl border border-neutral-200 bg-white px-3 py-2">
                      <span className={`flex h-6 w-8 flex-shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${x.posicao === 1 ? "bg-brand-teal text-white" : "bg-neutral-100 text-neutral-600"}`}>{posicao(x.posicao)}</span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold capitalize text-neutral-900">{rotuloDataCurta(x.data)}</p>
                        <p className="flex flex-wrap gap-x-2 text-[11px] text-neutral-500">
                          <span className={`rounded-full px-1.5 font-semibold ${COR[x.situacao.tipo]}`}>{rotuloSituacao(x.situacao)}</span>
                          {x.total > 1 && <span>{x.total} na fila</span>}
                          {linha?.naoAvisada && <span className="font-semibold text-amber-700">não avisada</span>}
                          {linha?.prazoAte && <span className={linha.prazoVencido ? "font-semibold text-rose-700" : "font-semibold text-amber-700"}>{linha.prazoVencido ? "prazo vencido" : `prazo até ${textoDataHora(linha.prazoAte)}`}</span>}
                        </p>
                      </div>
                      {!somenteLeitura && (
                        <button
                          type="button"
                          disabled={tirando}
                          onClick={() => confirmarTirar(p, [x.data])}
                          aria-label={`Tirar da fila do dia ${x.data}`}
                          className="flex-shrink-0 rounded-lg p-2 text-rose-700 disabled:opacity-50"
                        >
                          <UserMinus size={16} />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              <p className="line-clamp-2 text-xs text-neutral-500">{p.texto}</p>
              {!somenteLeitura && (() => {
                const link = buildWhatsAppLink(
                  p.cliente.whatsapp,
                  mensagemConfirmarDatas({
                    saudacao: saud(p.cliente),
                    taxa,
                    datas: g.datas.map((x) => ({ data: x.data, posicao: x.posicao, livre: dataAtendivel(x.situacao) })),
                  })
                );
                const simples = buildWhatsAppLink(
                  p.cliente.whatsapp,
                  mensagemConfirmarDatasSimples({
                    saudacao: saud(p.cliente),
                    datas: g.datas.map((x) => ({ data: x.data, total: x.total })),
                  })
                );
                return link ? (
                  <div className="space-y-1.5">
                    <a
                      href={link}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-conversa-cliente={g.clientId}
                      data-conversa-nome={nomeDe(p.cliente)}
                      data-conversa-origem="agenda"
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#25D366] py-2.5 text-sm font-semibold text-white"
                    >
                      <MessageCircle size={16} /> Perguntar se fica com alguma {g.datas.length === 1 ? "data" : `das ${g.datas.length} datas`}
                    </a>
                    {simples && (
                      <a
                        href={simples}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-conversa-cliente={g.clientId}
                        data-conversa-nome={nomeDe(p.cliente)}
                        data-conversa-origem="agenda"
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#25D366] bg-white py-2 text-xs font-semibold text-emerald-800"
                      >
                        <MessageCircle size={14} /> Mensagem simples (sem falar da taxa)
                      </a>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-neutral-500">Sem WhatsApp no cadastro para perguntar.</p>
                );
              })()}
              {!somenteLeitura && g.datas.length > 1 && (
                <button
                  type="button"
                  disabled={tirando}
                  onClick={() => confirmarTirar(p, g.datas.map((x) => x.data))}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-300 py-2 text-xs font-semibold text-rose-800 disabled:opacity-50"
                >
                  <UserMinus size={14} /> Tirar de todas as {g.datas.length} datas
                </button>
              )}
            </section>
          );
        });
      })()}
      {ver === "data" && datas.map((d) => {
        const atende = dataAtendivel(d.situacao);
        const hiproLivre = d.situacao.tipo === "um" ? d.situacao.hipro : null;
        return (
          <section key={d.data} className="cartao space-y-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold capitalize text-neutral-900">{rotuloDataCurta(d.data)}</h2>
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${COR[d.situacao.tipo]}`}>{rotuloSituacao(d.situacao)}</span>
            </div>
            {d.ocupantes.length > 0 && <p className="text-xs text-neutral-500">{d.ocupantes.join(" · ")}</p>}
            {d.disputa && !somenteLeitura && (() => {
              const primeira = d.fila.find((p) => p.clientId === d.disputa!.primeira);
              if (!primeira) return null;
              const livre = atende;
              const jaOfertada = livre && !!primeira.prazoAte && !primeira.prazoVencido;
              const link = buildWhatsAppLink(
                primeira.cliente.whatsapp,
                mensagemOutraInteressada({ saudacao: saud(primeira.cliente), data: d.data, livre, taxa, prazoAte: jaOfertada ? primeira.prazoAte : null })
              );
              const textos = [anotacaoDisputa(d.data), ...(livre && !jaOfertada ? [anotacaoOferta(d.data)] : [])];
              return (
                <div className="rounded-xl border border-violet-200 bg-violet-50 p-3">
                  <p className="flex items-start gap-2 text-sm font-semibold text-violet-900">
                    <Users size={16} className="mt-0.5 flex-shrink-0" />
                    {d.disputa.outras === 1 ? "Outra pessoa também quer" : `Mais ${d.disputa.outras} pessoas também querem`} esta data: avise {nomeDe(primeira.cliente)}, que pediu primeiro
                  </p>
                  <p className="mt-1 text-xs text-violet-800">
                    {livre
                      ? jaOfertada
                        ? "A mensagem lembra o prazo que ela já tem e pergunta se vai ficar com o dia."
                        : `A mensagem pergunta se ela vai ficar com o dia e já dá ${PRAZO_HORAS} horas para pagar a taxa.`
                      : "A data está ocupada: a mensagem só confirma se ela ainda quer esperar."}
                  </p>
                  {link ? (
                    <a
                      href={link}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => anotar(primeira.clientId, textos)}
                      data-conversa-cliente={primeira.clientId}
                      data-conversa-nome={nomeDe(primeira.cliente)}
                      data-conversa-origem="agenda"
                      className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-violet-700 py-2 text-xs font-semibold text-white"
                    >
                      <MessageCircle size={14} /> Perguntar se ela vai ficar com a data
                    </a>
                  ) : (
                    <button type="button" onClick={() => anotar(primeira.clientId, textos)} className="mt-2 w-full rounded-lg border border-violet-300 py-2 text-xs font-semibold text-violet-800">
                      Sem WhatsApp no cadastro: já avisei por outro meio
                    </button>
                  )}
                </div>
              );
            })()}

            {d.fila.length > 0 ? (
              <ol className="space-y-2">
                {d.fila.map((p, i) => {
                  const vez = i === 0 && !p.prazoVencido;
                  const wa = atende ? buildWhatsAppLink(p.cliente.whatsapp, mensagemDataNaFila(saud(p.cliente), d.data, undefined, taxa)) : null;
                  return (
                    <li key={p.clientId} className={`rounded-xl border p-3 ${vez ? "border-brand-teal bg-teal-50/60" : "border-neutral-200 bg-white"}`}>
                      <div className="flex items-start gap-2">
                        <span className={`flex h-7 w-9 flex-shrink-0 items-center justify-center rounded-full text-xs font-bold ${vez ? "bg-brand-teal text-white" : "bg-neutral-100 text-neutral-600"}`}>{posicao(i + 1)}</span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-neutral-900">
                            <LinkCliente id={p.clientId}>{nomeDe(p.cliente)}</LinkCliente>
                            {vez && (
                              <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-brand-teal/15 px-2 py-0.5 text-[11px] font-semibold text-brand-teal-dark">
                                <Star size={11} /> Preferência
                              </span>
                            )}
                          </p>
                          <p className="flex flex-wrap items-center gap-x-2 text-xs text-neutral-500">
                            <span className="inline-flex items-center gap-1">
                              <Clock3 size={12} /> Pediu em {quando(p.pediuEm)}
                            </span>
                            <span>{rotuloOrigemPedido(p.origem)}</span>
                            {p.cliente.city && <span className="capitalize">{p.cliente.city.toLowerCase()}</span>}
                          </p>
                          <p className="mt-1 line-clamp-2 text-xs text-neutral-600">{p.texto}</p>
                          {p.naoAvisada && !somenteLeitura && (() => {
                            const livre = atende && !p.ofertaEm && i === 0;
                            const atras = atende && i > 0;
                            const link = buildWhatsAppLink(
                              p.cliente.whatsapp,
                              mensagemListaEspera({
                                saudacao: saud(p.cliente),
                                ocupadas: !atende ? [d.data] : [],
                                livres: livre ? [d.data] : [],
                                comFila: atras ? [d.data] : [],
                                taxa,
                              })
                            );
                            const textos = [anotacaoAvisoListaEspera([d.data]), ...(livre ? [anotacaoOferta(d.data)] : [])];
                            return (
                              <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
                                <AlertTriangle size={13} className="flex-shrink-0" />
                                <span className="font-semibold">Ainda não avisada de que não é reserva</span>
                                {link ? (
                                  <a href={link} target="_blank" rel="noopener noreferrer" onClick={() => anotar(p.clientId, textos)} className="font-semibold text-brand-teal-dark underline">
                                    Avisar agora
                                  </a>
                                ) : (
                                  <button type="button" onClick={() => anotar(p.clientId, textos)} className="font-semibold underline">
                                    Já avisei
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                          {p.prazoAte && (
                            <p className={`mt-1.5 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold ${p.prazoVencido ? "bg-rose-50 text-rose-700" : "bg-amber-50 text-amber-800"}`}>
                              <AlarmClock size={13} />
                              {p.prazoVencido
                                ? `Prazo de ${PRAZO_HORAS} h vencido em ${textoDataHora(p.prazoAte)}: a vez passou para a próxima`
                                : `Avisada em ${textoDataHora(p.ofertaEm!)} · prazo até ${textoDataHora(p.prazoAte)}`}
                            </p>
                          )}
                          {p.prazoAte && <AcoesPrazo clienteId={p.clientId} cliente={p.cliente} data={d.data} prazoAte={p.prazoAte} vencido={!!p.prazoVencido} />}
                        </div>
                        <MenuAtalhosCliente clienteId={p.clientId} nome={nomeDe(p.cliente)} whatsapp={p.cliente.whatsapp} className="-mr-2 flex-shrink-0" />
                      </div>
                      {!somenteLeitura && atende && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => setReservar({ data: d.data, cliente: p.cliente, hipro: hiproLivre })}
                            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold ${vez ? "bg-neutral-900 text-white" : "border border-neutral-300 text-neutral-700"}`}
                          >
                            <CalendarPlus size={14} /> Reservar
                          </button>
                          {wa && !p.ofertaEm && (
                            <a
                              href={wa}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => registrarOferta(p, d.data)}
                              data-conversa-cliente={p.clientId}
                              data-conversa-nome={nomeDe(p.cliente)}
                              data-conversa-origem="agenda"
                              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-brand-teal py-2 text-xs font-semibold text-brand-teal"
                            >
                              <MessageCircle size={14} /> Avisar que está livre ({PRAZO_HORAS} h)
                            </a>
                          )}
                        </div>
                      )}
                      {!somenteLeitura && tirar?.clientId === p.clientId && tirar.data === d.data && (() => {
                        const todas = datasDaCliente(datas, p.clientId);
                        return (
                          <div className="mt-2 space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-3">
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-sm font-semibold text-rose-900">Tirar {nomeDe(p.cliente)} da fila</p>
                              <button type="button" onClick={() => setTirar(null)} aria-label="Fechar" className="-m-1 p-1 text-rose-700">
                                <X size={16} />
                              </button>
                            </div>
                            <p className="text-xs text-rose-800">Ela desistiu? Fica anotado na ficha dela e a próxima da fila passa à frente.</p>
                            <button
                              type="button"
                              disabled={tirando}
                              onClick={() => tirarDaFila(p, [d.data])}
                              className="w-full rounded-lg bg-rose-700 py-2 text-xs font-semibold text-white disabled:opacity-50"
                            >
                              Só do dia {d.data.slice(8, 10)}/{d.data.slice(5, 7)}
                            </button>
                            {todas.length > 1 && (
                              <button
                                type="button"
                                disabled={tirando}
                                onClick={() => tirarDaFila(p, todas)}
                                className="w-full rounded-lg border border-rose-300 bg-white py-2 text-xs font-semibold text-rose-800 disabled:opacity-50"
                              >
                                De todas as {todas.length} datas ({todas.map((x) => `${x.slice(8, 10)}/${x.slice(5, 7)}`).join(", ")})
                              </button>
                            )}
                          </div>
                        );
                      })()}
                      {!somenteLeitura && !(tirar?.clientId === p.clientId && tirar.data === d.data) && (() => {
                        // Mensagem simples (15/12/2026, pedido do dono): todas as datas dela, sem falar da taxa.
                        const dela = datas.filter((x) => x.fila.some((q) => q.clientId === p.clientId)).map((x) => ({ data: x.data, total: x.fila.length }));
                        const simples = buildWhatsAppLink(p.cliente.whatsapp, mensagemConfirmarDatasSimples({ saudacao: saud(p.cliente), datas: dela }));
                        return (
                        <div className="mt-2 flex items-center justify-between gap-2">
                          {simples ? (
                            <a
                              href={simples}
                              target="_blank"
                              rel="noopener noreferrer"
                              data-conversa-cliente={p.clientId}
                              data-conversa-nome={nomeDe(p.cliente)}
                              data-conversa-origem="agenda"
                              className="inline-flex items-center gap-1 rounded-lg border border-[#25D366] bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-800"
                            >
                              <MessageCircle size={13} /> Mensagem simples{dela.length > 1 ? ` (${dela.length} datas)` : ""}
                            </a>
                          ) : <span />}
                          <button
                            type="button"
                            onClick={() => setTirar({ clientId: p.clientId, data: d.data })}
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-rose-700"
                          >
                            <UserMinus size={13} /> Tirar da fila
                          </button>
                        </div>
                        );
                      })()}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="text-xs text-neutral-500">Ninguém na fila desta data agora.</p>
            )}

            {d.sairam.length > 0 && (
              <div className="rounded-xl bg-neutral-50 p-3">
                <p className="text-xs font-semibold text-neutral-700">Saíram da fila porque reservaram outra data</p>
                <ul className="mt-1 space-y-1.5">
                  {d.sairam.map((p) => (
                    <li key={p.clientId} className="flex items-center justify-between gap-2 text-xs">
                      <span className="min-w-0 truncate text-neutral-600">
                        <LinkCliente id={p.clientId}>{nomeDe(p.cliente)}</LinkCliente> · pediu em {quando(p.pediuEm)}
                      </span>
                      {!somenteLeitura && (
                        <button
                          type="button"
                          disabled={voltando === `${p.clientId}|${d.data}`}
                          onClick={() => porDeVolta(p, d.data)}
                          className="inline-flex flex-shrink-0 items-center gap-1 rounded-lg border border-neutral-300 px-2 py-1 font-medium text-neutral-700 disabled:opacity-50"
                        >
                          <RotateCcw size={12} /> Pôr de volta
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        );
      })}

      {reservar && (
        <ReservarHiproModal
          clients={[]}
          equipments={equipOrdenados(reservar.hipro)}
          defaultDate={reservar.data}
          fixedClientId={reservar.cliente.id}
          fixedClientName={reservar.cliente.name ?? undefined}
          onClose={() => setReservar(null)}
          onCreated={() => {
            setReservar(null);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}
