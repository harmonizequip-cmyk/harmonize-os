"use client";

// Anotar interesse em data (08/12/2026, pedido do dono: "tenho medo dos clientes
// acharem que já agendaram"). Em três toques: escolher as datas (o calendário
// mostra o que está livre), mandar a mensagem pronta no WhatsApp que diz que
// AINDA NÃO é reserva e que a reserva só se conclui com o pagamento da taxa, e
// confirmar que mandou. Sem a confirmação, o pedido fica como "cliente não
// avisada" na Fila de datas e no Dashboard. Regras em lib/lista-espera.ts.
// Abre pelo evento EVENTO_ANOTAR_INTERESSE (abrirAnotarInteresse).

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CalendarHeart, Copy, MessageCircle, Users, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { avisar } from "@/components/Dialogos";
import ClientPicker, { type ClientOption } from "@/components/ClientPicker";
import EscolherDatasInteresse from "@/components/EscolherDatasInteresse";
import { hojeLocal, somarDias } from "@/lib/period";
import { agendaDoEncaixe } from "@/lib/encaixe";
import { dataAtendivel, rotuloSituacao, situacaoDaData, type SituacaoData } from "@/lib/pedidos-data";
import { buscarTodas } from "@/lib/buscar-todas";
import { aplicarPrazos, anotacaoOferta, filaCompleta, ofertasDasAnotacoes, PRAZO_HORAS, type AnotacaoFila, type PosicaoFila, type ReservaFila } from "@/lib/fila-datas";
import { rotuloDataCurta } from "@/lib/datas-interesse";
import { saudacaoCurta } from "@/lib/saudacao";
import { buildWhatsAppLink } from "@/lib/format";
import { marcarConversaAberta } from "@/lib/registro-conversa";
import {
  AVISO_DATAS_NO_MES,
  EVENTO_ANOTAR_INTERESSE,
  anotacaoAvisoListaEspera,
  anotacaoDisputa,
  anotacaoInteresse,
  mensagemOutraInteressada,
  mensagemListaEspera,
  mesesComMuitasDatas,
} from "@/lib/lista-espera";

type Cliente = { id: string; name: string | null; display_name: string | null; treatment: string | null; whatsapp: string | null };
type Passo = "datas" | "mensagem" | "confirmar" | "disputa";
type NaFrente = { data: string; clientId: string; nome: string; whatsapp: string | null; saudacao: string; prazoAte: string | null; outras: number };
type Marca = "livre" | "um" | "ocupado" | "bloqueado";

const MESES = 6;


function nomeMes(m: string) {
  return new Date(`${m}-15T12:00:00Z`).toLocaleDateString("pt-BR", { month: "long", timeZone: "UTC" });
}

export default function AnotarInteresseHost() {
  const [aberto, setAberto] = useState(false);
  const [passo, setPasso] = useState<Passo>("datas");
  const [clientes, setClientes] = useState<ClientOption[]>([]);
  const [clienteId, setClienteId] = useState("");
  const [fixo, setFixo] = useState(false);
  const [cliente, setCliente] = useState<Cliente | null>(null);
  const [jaPedidas, setJaPedidas] = useState<string[]>([]);
  // Fila de todas as datas (para saber quem pediu antes) e os nomes de quem está nela.
  const [filas, setFilas] = useState<Map<string, (PosicaoFila & { prazoAte?: string | null; prazoVencido?: boolean })[]>>(new Map());
  const [pessoas, setPessoas] = useState<Map<string, Cliente>>(new Map());
  const [avisadas, setAvisadas] = useState<Set<string>>(new Set());
  const [situacoes, setSituacoes] = useState<Map<string, SituacaoData>>(new Map());
  const [taxa, setTaxa] = useState<number | null>(null);
  const [datas, setDatas] = useState<string[]>([]);
  const [obs, setObs] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [agora, setAgora] = useState(() => new Date().toISOString());
  const hoje = hojeLocal();

  useEffect(() => {
    function abrir(e: Event) {
      const d = (e as CustomEvent<{ clientId?: string | null; nome?: string | null }>).detail ?? {};
      setPasso("datas");
      setDatas([]);
      setObs("");
      setCliente(null);
      setJaPedidas([]);
      setClienteId(d.clientId ?? "");
      setFixo(!!d.clientId);
      setAberto(true);
    }
    window.addEventListener(EVENTO_ANOTAR_INTERESSE, abrir);
    return () => window.removeEventListener(EVENTO_ANOTAR_INTERESSE, abrir);
  }, []);

  // Agenda dos próximos meses, taxa e (sem cliente fixa) a lista para escolher.
  useEffect(() => {
    if (!aberto) return;
    const supabase = createClient();
    const ate = somarDias(hoje, MESES * 31 + 31);
    (async () => {
      const [ev, bl, tx] = await Promise.all([
        supabase
          .from("calendar_events")
          .select("date_start, date_end, event_type")
          .neq("status", "cancelada")
          .eq("is_test", false)
          .in("event_type", ["hipro_1", "hipro_2"])
          .gte("date_start", somarDias(hoje, -62))
          .lte("date_start", ate)
          .limit(3000),
        supabase.from("bloqueios_equipamento").select("data_inicio, data_fim").lte("data_inicio", ate).gte("data_fim", hoje),
        supabase.rpc("valor_taxa_atual"),
      ]);
      if (ev.error || bl.error) {
        avisar(`Não consegui ler a agenda: ${(ev.error ?? bl.error)!.message}`, "erro");
        return;
      }
      const porHipro = agendaDoEncaixe((ev.data ?? []) as any[], bl.data ?? [], hoje).porHipro;
      const mapa = new Map<string, SituacaoData>();
      for (let d = somarDias(hoje, 1); d <= ate; d = somarDias(d, 1)) mapa.set(d, situacaoDaData(d, hoje, porHipro));
      setSituacoes(mapa);
      const v = Number(tx.data);
      setTaxa(!tx.error && v > 0 ? v : null);
    })();
    if (!fixo) {
      supabase
        .from("clients")
        .select("id, name, city, whatsapp")
        .eq("is_test", false)
        .order("name")
        .limit(3000)
        .then(({ data }) => setClientes((data ?? []) as ClientOption[]));
    }
  }, [aberto, fixo, hoje]);

  // A fila de todas as datas: quem pediu antes e o que esta cliente já pediu.
  useEffect(() => {
    if (!aberto) return;
    const supabase = createClient();
    const desde = `${somarDias(hoje, -180)}T00:00:00`;
    (async () => {
      try {
        const [an, rs] = await Promise.all([
          buscarTodas<AnotacaoFila>((a, b) =>
            supabase
              .from("cliente_anotacoes")
              .select("client_id, texto, created_at, origem")
              .not("origem", "in", "(campanha,indicacao)")
              .gte("created_at", desde)
              .order("created_at")
              .order("id")
              .range(a, b)
          ),
          supabase
            .from("calendar_events")
            .select("client_id, created_at, date_start, date_end")
            .in("event_type", ["hipro_1", "hipro_2"])
            .neq("status", "cancelada")
            .eq("is_test", false)
            .not("client_id", "is", null)
            .gte("created_at", desde)
            .limit(3000),
        ]);
        if (rs.error) throw new Error(rs.error.message);
        const ofertas = ofertasDasAnotacoes(an);
        const agoraIso = new Date().toISOString();
        const brutas = filaCompleta(an, hoje, (rs.data ?? []) as ReservaFila[]).filas;
        const comPrazo = new Map([...brutas].map(([d, l]) => [d, aplicarPrazos(d, l, ofertas, agoraIso)]));
        setFilas(comPrazo);
        const ids = [...new Set([...comPrazo.values()].flat().map((p) => p.clientId))];
        if (ids.length) {
          const cl = await supabase.from("clients").select("id, name, display_name, treatment, whatsapp, is_test").in("id", ids);
          setPessoas(new Map(((cl.data ?? []) as (Cliente & { is_test: boolean })[]).filter((c) => !c.is_test).map((c) => [c.id, c])));
        }
      } catch (e) {
        avisar(`Não consegui ler a fila de datas: ${e instanceof Error ? e.message : String(e)}`, "erro");
      }
    })();
  }, [aberto, hoje]);

  useEffect(() => {
    setJaPedidas(clienteId ? [...filas].filter(([, l]) => l.some((p) => p.clientId === clienteId)).map(([d]) => d) : []);
  }, [filas, clienteId]);

  // Cadastro da cliente.
  useEffect(() => {
    if (!aberto || !clienteId) {
      setCliente(null);
      return;
    }
    createClient()
      .from("clients")
      .select("id, name, display_name, treatment, whatsapp")
      .eq("id", clienteId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) return avisar(`Não consegui ler o cadastro: ${error.message}`, "erro");
        setCliente((data ?? null) as Cliente | null);
      });
  }, [aberto, clienteId]);

  const marcas = useMemo(() => {
    const m: Record<string, Marca> = {};
    for (const [d, s] of situacoes) {
      if (s.tipo === "livre" || s.tipo === "um" || s.tipo === "ocupado" || s.tipo === "bloqueado") m[d] = s.tipo;
    }
    return m;
  }, [situacoes]);

  const novas = datas.filter((d) => !jaPedidas.includes(d));
  // Data livre só é oferecida a ela (24 h) quando ninguém pediu antes; senão ela entra na espera atrás.
  const temAlguemNaFrente = (d: string) => (filas.get(d) ?? []).some((p) => p.clientId !== clienteId && pessoas.has(p.clientId) && !p.prazoVencido);
  const livres = novas.filter((d) => {
    const s = situacoes.get(d);
    return !!s && dataAtendivel(s) && !temAlguemNaFrente(d);
  });
  const comFila = novas.filter((d) => {
    const s = situacoes.get(d);
    return !!s && dataAtendivel(s) && temAlguemNaFrente(d);
  });
  const ocupadas = novas.filter((d) => !livres.includes(d) && !comFila.includes(d));
  // Quem já está na frente nas datas novas (outra cliente, prazo não vencido): ela precisa saber que chegou outra.
  const naFrente: NaFrente[] = novas.flatMap((d) => {
    const outras = (filas.get(d) ?? []).filter((p) => p.clientId !== clienteId && pessoas.has(p.clientId) && !p.prazoVencido);
    const p = outras[0];
    if (!p) return [];
    const c = pessoas.get(p.clientId)!;
    return [
      {
        data: d,
        clientId: p.clientId,
        nome: c.display_name || c.name || "Sem nome",
        whatsapp: c.whatsapp,
        saudacao: saudacaoCurta({ name: c.name, treatment: c.treatment, displayName: c.display_name }),
        prazoAte: p.prazoAte ?? null,
        outras: outras.length,
      },
    ];
  });
  const muitas = mesesComMuitasDatas([...jaPedidas, ...datas]);
  const nome = cliente?.display_name || cliente?.name || "a cliente";
  const mensagem = cliente
    ? mensagemListaEspera({
        saudacao: saudacaoCurta({ name: cliente.name, treatment: cliente.treatment, displayName: cliente.display_name }),
        ocupadas,
        livres,
        comFila,
        taxa,
        agora,
      })
    : "";
  const link = cliente ? buildWhatsAppLink(cliente.whatsapp, mensagem) : null;

  if (!aberto || typeof document === "undefined") return null;

  function fechar() {
    if (passo === "mensagem" || passo === "confirmar") {
      avisar(`Interesse anotado. ${nome} fica como "não avisada" na Fila de datas até você confirmar que mandou a mensagem.`);
    }
    setAberto(false);
  }

  async function salvarInteresse() {
    if (!clienteId || novas.length === 0) return;
    setSalvando(true);
    const { error } = await createClient().rpc("salvar_anotacao_cliente", {
      p_client_id: clienteId,
      p_texto: anotacaoInteresse(novas, obs),
      p_origem: "digitada",
    });
    setSalvando(false);
    if (error) return avisar(error.message, "erro");
    setAgora(new Date().toISOString());
    setPasso("mensagem");
  }

  async function confirmarEnvio() {
    setSalvando(true);
    const supabase = createClient();
    const textos = [anotacaoAvisoListaEspera(novas), ...livres.map((d) => anotacaoOferta(d, agora))];
    for (const t of textos) {
      const { error } = await supabase.rpc("salvar_anotacao_cliente", { p_client_id: clienteId, p_texto: t, p_origem: "digitada" });
      if (error) {
        setSalvando(false);
        return avisar(error.message, "erro");
      }
    }
    setSalvando(false);
    if (naFrente.length > 0) {
      setAvisadas(new Set());
      setPasso("disputa");
      return;
    }
    setAberto(false);
    avisar(
      livres.length > 0
        ? `Pronto. ${nome} foi avisada e tem 24 horas para pagar a taxa das datas livres.`
        : `Pronto. ${nome} está na lista de espera e sabe que ainda não é reserva.`
    );
  }

  async function copiar() {
    try {
      await navigator.clipboard.writeText(mensagem);
      avisar("Mensagem copiada.");
      setPasso("confirmar");
    } catch {
      avisar("Não consegui copiar. Selecione o texto e copie.", "erro");
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 sm:items-center" onClick={fechar}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <CalendarHeart size={18} className="text-brand-teal-dark" />
            <h2 className="text-base font-semibold text-neutral-900">Anotar interesse em data</h2>
          </div>
          <button type="button" aria-label="Fechar" onClick={fechar} className="flex h-9 w-9 items-center justify-center rounded-lg text-neutral-500">
            <X size={18} />
          </button>
        </div>
        <p className="mt-1 text-xs text-neutral-500">
          {passo === "disputa"
            ? "Outra pessoa quer a mesma data"
            : `Passo ${passo === "datas" ? 1 : passo === "mensagem" ? 2 : 3} de 3 · ${passo === "datas" ? "datas" : passo === "mensagem" ? "avisar a cliente" : "confirmar"}`}
        </p>

        {passo === "datas" && (
          <div className="mt-3 space-y-3">
            {fixo ? (
              <p className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm font-medium text-neutral-800">{nome}</p>
            ) : (
              <ClientPicker clients={clientes} value={clienteId} onChange={setClienteId} onClientCreated={(c) => setClientes((p) => [...p, c])} />
            )}
            {jaPedidas.length > 0 && (
              <p className="rounded-lg bg-neutral-100 px-3 py-2 text-xs text-neutral-700">
                Já está na fila de: {jaPedidas.map((d) => rotuloDataCurta(d)).join(", ")}
              </p>
            )}
            <EscolherDatasInteresse hoje={hoje} valor={datas} onChange={setDatas} mesesAFrente={MESES} marcas={marcas} />
            {novas.length > 0 && (
              <ul className="space-y-1 text-sm">
                {novas.map((d) => {
                  const s = situacoes.get(d);
                  const frente = naFrente.find((n) => n.data === d);
                  return (
                    <li key={d}>
                      <div className="flex justify-between gap-2">
                        <span className="capitalize text-neutral-800">{rotuloDataCurta(d)}</span>
                        <span className={s && dataAtendivel(s) ? "text-emerald-700" : "text-rose-700"}>
                          {s ? (dataAtendivel(s) ? `${rotuloSituacao(s)}: oferecer 24 h` : `${rotuloSituacao(s)}: lista de espera`) : "..."}
                        </span>
                      </div>
                      {frente && (
                        <p className="mt-0.5 flex items-center gap-1 text-xs text-violet-800">
                          <Users size={12} /> {frente.nome} pediu antes{frente.outras > 1 ? ` (e mais ${frente.outras - 1})` : ""}: ela fica na frente
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {datas.length > 0 && novas.length === 0 && <p className="text-xs text-neutral-500">Essas datas ela já tinha pedido.</p>}
            {muitas.length > 0 && (
              <p className="flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                <span>
                  {muitas.map((m) => `${m.quantas} datas em ${nomeMes(m.mes)}`).join(" e ")}. Mais de {AVISO_DATAS_NO_MES} no mesmo mês costuma ser só
                  sondagem: vale perguntar qual ela prefere.
                </span>
              </p>
            )}
            <textarea
              value={obs}
              onChange={(e) => setObs(e.target.value)}
              rows={2}
              placeholder="Observação (opcional): cidade, HIPRO, horário..."
              className="w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm"
            />
            <button
              type="button"
              disabled={salvando || !clienteId || novas.length === 0}
              onClick={salvarInteresse}
              className="w-full rounded-xl bg-neutral-900 py-3 text-sm font-semibold text-white disabled:opacity-40"
            >
              {salvando ? "Salvando..." : "Anotar e preparar a mensagem"}
            </button>
          </div>
        )}

        {passo === "mensagem" && (
          <div className="mt-3 space-y-3">
            <p className="text-sm text-neutral-700">
              Interesse anotado. Agora avise {nome}: a mensagem deixa claro que <strong>ainda não é reserva</strong> e que só conclui com o pagamento da taxa.
            </p>
            <pre className="whitespace-pre-wrap rounded-xl border border-neutral-200 bg-neutral-50 p-3 font-sans text-sm text-neutral-800">{mensagem}</pre>
            {link ? (
              <a
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  marcarConversaAberta({ clientId: clienteId, nome, origem: "manual" });
                  setPasso("confirmar");
                }}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white"
              >
                <MessageCircle size={16} /> Abrir no WhatsApp
              </a>
            ) : (
              <p className="text-xs text-amber-800">Ela está sem WhatsApp no cadastro: copie e mande por onde vocês conversam.</p>
            )}
            <button type="button" onClick={copiar} className="flex w-full items-center justify-center gap-2 rounded-xl border border-neutral-300 py-2.5 text-sm font-medium text-neutral-700">
              <Copy size={15} /> Copiar mensagem
            </button>
          </div>
        )}

        {passo === "confirmar" && (
          <div className="mt-3 space-y-3">
            <p className="text-sm font-medium text-neutral-900">Você mandou a mensagem para {nome}?</p>
            <p className="text-xs text-neutral-500">
              {livres.length > 0
                ? "Confirmando, as datas livres ficam separadas para ela por 24 horas (o prazo aparece na Fila de datas)."
                : "Confirmando, o pedido aparece como avisado na Fila de datas."}
            </p>
            <button
              type="button"
              disabled={salvando}
              onClick={confirmarEnvio}
              className="w-full rounded-xl bg-neutral-900 py-3 text-sm font-semibold text-white disabled:opacity-40"
            >
              {salvando ? "Salvando..." : "Sim, mandei"}
            </button>
            <div className="flex gap-2">
              <button type="button" onClick={() => setPasso("mensagem")} className="flex-1 rounded-xl border border-neutral-300 py-2.5 text-sm text-neutral-700">
                Ver a mensagem
              </button>
              <button type="button" onClick={fechar} className="flex-1 rounded-xl border border-neutral-300 py-2.5 text-sm text-neutral-700">
                Ainda não
              </button>
            </div>
          </div>
        )}
        {passo === "disputa" && (
          <div className="mt-3 space-y-3">
            <p className="text-sm text-neutral-700">
              {nome} foi avisada. Agora avise quem pediu antes: outra pessoa também quer a data. Pergunte se ela vai ficar com o dia.
            </p>
            {naFrente.map((n) => {
              const s = situacoes.get(n.data);
              const livre = !!s && dataAtendivel(s);
              const jaOfertada = livre && !!n.prazoAte;
              const msg = mensagemOutraInteressada({ saudacao: n.saudacao, data: n.data, livre, taxa, prazoAte: jaOfertada ? n.prazoAte : null });
              const link = buildWhatsAppLink(n.whatsapp, msg);
              const k = `${n.clientId}|${n.data}`;
              const feito = avisadas.has(k);
              const registrar = async () => {
                const supabase = createClient();
                for (const t of [anotacaoDisputa(n.data), ...(livre && !jaOfertada ? [anotacaoOferta(n.data)] : [])]) {
                  const { error } = await supabase.rpc("salvar_anotacao_cliente", { p_client_id: n.clientId, p_texto: t, p_origem: "digitada" });
                  if (error) return avisar(error.message, "erro");
                }
                setAvisadas((a) => new Set(a).add(k));
              };
              return (
                <div key={k} className="rounded-xl border border-violet-200 bg-violet-50 p-3">
                  <p className="text-sm font-semibold capitalize text-violet-900">{rotuloDataCurta(n.data)}</p>
                  <p className="text-xs text-violet-800">
                    {n.nome} pediu antes.{" "}
                    {livre ? (jaOfertada ? "A mensagem lembra o prazo dela." : `A mensagem dá ${PRAZO_HORAS} horas para ela pagar a taxa.`) : "A data está ocupada: só confirma se ela continua esperando."}
                  </p>
                  {feito ? (
                    <p className="mt-2 text-xs font-semibold text-emerald-700">Anotado: {n.nome} foi avisada.</p>
                  ) : link ? (
                    <a
                      href={link}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        marcarConversaAberta({ clientId: n.clientId, nome: n.nome, origem: "manual" });
                        registrar();
                      }}
                      className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-violet-700 py-2.5 text-xs font-semibold text-white"
                    >
                      <MessageCircle size={14} /> Perguntar a {n.nome} se vai ficar com a data
                    </a>
                  ) : (
                    <button type="button" onClick={registrar} className="mt-2 w-full rounded-lg border border-violet-300 py-2 text-xs font-semibold text-violet-800">
                      Sem WhatsApp no cadastro: já avisei por outro meio
                    </button>
                  )}
                </div>
              );
            })}
            <button type="button" onClick={() => setAberto(false)} className="w-full rounded-xl border border-neutral-300 py-2.5 text-sm text-neutral-700">
              {naFrente.every((n) => avisadas.has(`${n.clientId}|${n.data}`)) ? "Concluir" : "Avisar depois (fica na Fila de datas)"}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
