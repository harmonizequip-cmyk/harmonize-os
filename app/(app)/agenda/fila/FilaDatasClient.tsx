"use client";

// Fila de datas (06/12/2026, pedido do dono): cada data pedida, com quem pediu
// em ordem de chegada (1ª tem a preferência). Na vez: a primeira da fila.
// Quem saiu por ter reservado outra data pode voltar à mão ("Pôr de volta").

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlarmClock, AlertTriangle, BellRing, CalendarHeart, CalendarPlus, CalendarSearch, Clock3, MessageCircle, RotateCcw, Star, Users } from "lucide-react";
import MelhoresDatasModal from "@/components/MelhoresDatasModal";
import { createClient } from "@/lib/supabase/client";
import { avisar } from "@/components/Dialogos";
import { useSomenteLeitura } from "@/components/SomenteLeitura";
import { LinkCliente } from "@/components/Atalhos";
import MenuAtalhosCliente from "@/components/MenuAtalhosCliente";
import AcoesPrazo from "@/components/AcoesPrazo";
import type { ClienteFila, DataNaFila, PessoaFila } from "@/lib/carregar-fila-datas";
import { abrirAnotarInteresse, alertasDaFila, anotacaoAvisoListaEspera, anotacaoDisputa, anotacaoOutrasDatas, DIAS_CHEGANDO, mensagemListaEspera, mensagemOutraInteressada, mensagemOutrasDatas } from "@/lib/lista-espera";
import { somarDias } from "@/lib/period";
import type { PrazoComCliente } from "@/lib/carregar-prazos";
import { textoHoras } from "@/lib/fila-datas";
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
      {datas.map((d) => {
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
