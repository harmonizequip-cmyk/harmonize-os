import Link from "next/link";
import { CalendarCheck, House, MapPin, MessageCircle, StickyNote } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { hojeLocal } from "@/lib/period";
import { carregarRelacionamento } from "@/lib/carregar-relacionamento";
import { carregarEncaixeCompleto } from "@/lib/carregar-encaixe";
import { mensagemEncaixe } from "@/lib/encaixe";
import { fetchPreferencias } from "@/lib/settings";
import { ROTULO_CLASSE } from "@/lib/relacionamento";
import { saudacaoCurta } from "@/lib/saudacao";
import { buildWhatsAppLink } from "@/lib/format";
import HeroTela from "@/components/ui/HeroTela";
import { LinkCliente } from "@/components/Atalhos";
import MenuAtalhosCliente from "@/components/MenuAtalhosCliente";

// Encaixe de datas livres: dias sem HIPRO marcado com atendimento no dia
// anterior ou seguinte, e quem está perto (até RAIO_KM) para oferecer a data.
// Regras em lib/encaixe.ts. ?data=AAAA-MM-DD mostra só aquele dia (vem do
// cancelamento ou reagendamento).
export const dynamic = "force-dynamic";

function dataLonga(iso: string) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit" });
}

export default async function EncaixePage(props: { searchParams: Promise<{ data?: string }> }) {
  const sp = await props.searchParams;
  const somenteDia = sp.data && /^\d{4}-\d{2}-\d{2}$/.test(sp.data) ? sp.data : null;
  const hoje = hojeLocal();
  const supabase = createClient();
  const { encaixe, relacionamento, mensagens } = await fetchPreferencias(supabase);
  const RAIO_KM = encaixe.raioKm;
  const POR_DATA = encaixe.porData;
  let erro: string | null = null;
  let lista: Awaited<ReturnType<typeof carregarEncaixeCompleto>>["lista"] = [];
  let semReferencia: string[] = [];
  let baseValida = false;
  try {
    ({ lista, semReferencia, baseValida } = await carregarEncaixeCompleto(supabase, hoje, {
      somenteDia,
      encaixe,
      incluirBase: true,
      pessoas: await carregarRelacionamento(supabase, hoje, relacionamento),
    }));
  } catch (e) {
    erro = e instanceof Error ? e.message : "Não consegui montar o encaixe.";
  }
  const totalPessoas = lista.reduce((s, o) => s + o.candidatas.length, 0);
  const soUmHipro = somenteDia ? lista[0]?.hiproLivre : undefined;
  const nomeHipro = (h: string) => (h === "hipro_1" ? "HIPRO 1" : "HIPRO 2");

  return (
    <div className="space-y-4">
      <HeroTela
        etiqueta="Agenda · encaixe"
        rotulo={
          somenteDia
            ? `${soUmHipro ? `${nomeHipro(soUmHipro)} livre` : "Data livre"}: ${dataLonga(somenteDia)}`
            : "Oferecer datas livres"
        }
        valor={somenteDia ? totalPessoas : lista.length}
        apoio={
          somenteDia
            ? `${totalPessoas === 1 ? "pessoa perto" : "pessoas perto"} de onde você vai estar`
            : `${lista.length === 1 ? "data" : "datas"} nos próximos ${encaixe.diasAFrente} dias, com quem está até ${RAIO_KM} km de onde você vai estar`
        }
        chips={[
          { texto: `Raio de ${RAIO_KM} km em linha reta`, icone: MapPin },
          ...(baseValida ? [{ texto: `Base: ${encaixe.cidadeBase}`, icone: House }] : []),
        ]}
      />
      <h1 className="sr-only">Encaixe de datas livres</h1>

      {erro && <p className="cartao p-4 text-sm text-rose-700">{erro}</p>}

      {!erro && lista.length === 0 && (
        <div className="cartao p-5 text-sm text-neutral-600">
          {somenteDia ? (
            <>
              Nada para encaixar em {dataLonga(somenteDia)}. Pode ser que os dois HIPROs estejam ocupados, que você não tenha
              atendimento no dia anterior nem no seguinte, ou que ninguém sem reserva more a até {RAIO_KM} km. Quem pediu esta
              data numa anotação aparece aqui mesmo longe.
            </>
          ) : (
            <>Nenhuma data livre nos próximos {encaixe.diasAFrente} dias com alguém por perto.</>
          )}
          {somenteDia && (
            <Link href="/agenda/encaixe" className="mt-3 block font-semibold text-brand-teal-dark">
              Ver todas as datas para encaixar
            </Link>
          )}
        </div>
      )}

      {lista.map((o) => (
        <section key={o.data} className="cartao p-4">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-2xl bg-teal-50 text-teal-700">
              <CalendarCheck size={19} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-base font-bold capitalize text-neutral-900">{dataLonga(o.data)}</p>
              <p className="text-xs text-neutral-500">
                {o.origem === "pedido" ? (
                  <>Sem atendimento perto, mas alguém pediu esta data</>
                ) : o.origem === "base" ? (
                  <>Sem atendimento perto: saindo de {o.ancoras[0]?.cidade}</>
                ) : (
                  <>
                    Você vai estar em{" "}
                    {o.ancoras
                      .map((a) => `${a.cidade} (${a.dia < o.data ? "dia anterior" : "dia seguinte"})`)
                      .join(" e ")}
                  </>
                )}
              </p>
              {o.hiproLivre && (
                <p className="mt-1 text-xs font-semibold text-amber-700">Só o {nomeHipro(o.hiproLivre)} está livre neste dia</p>
              )}
            </div>
            <Link href={`/agenda?date=${o.data}`} className="whitespace-nowrap text-xs font-semibold text-brand-teal-dark">
              Abrir dia
            </Link>
          </div>

          <ul className="mt-3 divide-y divide-neutral-100">
            {o.candidatas.slice(0, POR_DATA).map((c) => {
              const classe = ROTULO_CLASSE[c.pessoa.classe];
              const zap = buildWhatsAppLink(c.pessoa.whatsapp, mensagemEncaixe(c.pessoa, o.data, c.perto, saudacaoCurta, mensagens));
              return (
                <li key={c.pessoa.id} className="flex items-center gap-2 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-neutral-900">
                      <LinkCliente id={c.pessoa.id}>{c.pessoa.displayName || c.pessoa.nome}</LinkCliente>
                    </p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-neutral-500">
                      <span className={`rounded-full px-1.5 py-0.5 text-[10.5px] font-bold ${classe.cor}`}>{classe.rotulo}</span>
                      {c.pediuData && (
                        <span className="rounded-full bg-teal-600 px-1.5 py-0.5 text-[10.5px] font-bold text-white">Pediu esta data</span>
                      )}
                      {!c.pediuData && c.interesse && (
                        <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10.5px] font-bold text-amber-800">Interesse anotado</span>
                      )}
                      <span>
                        {c.km !== null
                          ? `${c.cidadeDela ?? c.pessoa.cidade} · ~${Math.round(c.km)} km de ${c.perto}`
                          : (c.pessoa.cidade ?? "sem cidade no cadastro")}
                      </span>
                      {c.pessoa.devida && <span className="font-semibold text-amber-600">hora de conversar</span>}
                    </p>
                    {c.interesse && (
                      <p className="mt-1 flex items-start gap-1 text-[11.5px] italic text-neutral-600">
                        <StickyNote size={12} className="mt-0.5 flex-shrink-0 text-amber-600" />
                        <span className="line-clamp-2">
                          {new Date(c.interesse.em).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" })}: {c.interesse.texto}
                        </span>
                      </p>
                    )}
                  </div>
                  {zap ? (
                    <a
                      href={zap}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-conversa-cliente={c.pessoa.id}
                      data-conversa-nome={c.pessoa.displayName || c.pessoa.nome}
                      data-conversa-origem="encaixe"
                      className="inline-flex h-10 flex-shrink-0 items-center gap-1.5 rounded-xl bg-emerald-50 px-3 text-xs font-bold text-emerald-700"
                    >
                      <MessageCircle size={15} /> Oferecer
                    </a>
                  ) : (
                    <span className="flex-shrink-0 text-[11px] text-neutral-400">sem WhatsApp</span>
                  )}
                  <MenuAtalhosCliente
                    clienteId={c.pessoa.id}
                    nome={c.pessoa.nome}
                    nomeCurto={c.pessoa.displayName}
                    tratamento={c.pessoa.treatment}
                    className="-mr-2 flex-shrink-0"
                  />
                </li>
              );
            })}
          </ul>
          {o.candidatas.length > POR_DATA && (
            <p className="mt-1 text-xs text-neutral-400">
              Mostrando as {POR_DATA} primeiras de {o.candidatas.length}: quem pediu a data e quem tem interesse anotado vêm antes.
            </p>
          )}
        </section>
      ))}

      {!erro && semReferencia.length > 0 && (
        <div className="cartao p-4 text-sm text-neutral-600">
          <p className="flex items-center gap-2 font-bold text-neutral-900">
            <House size={16} className="text-brand-teal-dark" />
            {semReferencia.length === 1 ? "1 dia livre" : `${semReferencia.length} dias livres`} sem atendimento por perto
          </p>
          <p className="mt-1 text-xs text-neutral-500">
            {semReferencia.map((d) => new Date(`${d}T12:00:00`).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })).join(", ")}
          </p>
          <p className="mt-2">
            {encaixe.cidadeBase.trim()
              ? `A cidade base "${encaixe.cidadeBase}" não está em Configurações > Cidades. Cadastre a posição dela para ver quem está perto de você nesses dias.`
              : "Preencha a sua cidade base para ver, nesses dias, quem está perto de você."}
          </p>
          <Link
            href={encaixe.cidadeBase.trim() ? "/configuracoes?secao=cidades" : "/configuracoes?secao=agenda"}
            className="mt-2 inline-block font-semibold text-brand-teal-dark"
          >
            {encaixe.cidadeBase.trim() ? "Abrir Cidades" : "Preencher a cidade base"}
          </Link>
        </div>
      )}
    </div>
  );
}
