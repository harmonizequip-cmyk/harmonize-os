"use client";

// Uma conversa do WhatsApp da Harmonize (etapa 1, 07/12/2026). Mensagens por
// dia (a pessoa à esquerda, você à direita, "pelo celular" no que saiu do
// WhatsApp Business do aparelho), mídia por link assinado da pasta whatsapp,
// campo para responder (só dentro das 24 h) pela Edge Function whatsapp-enviar.
// Ao abrir, marca como lida. Atualiza a cada 15 s enquanto está à vista.
// Etapa 2: cartão "O que a IA viu" (AnaliseIa) com a resposta sugerida, que
// "Usar" põe no campo de responder.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  Check,
  CheckCheck,
  ChevronLeft,
  Clock,
  ExternalLink,
  FileText,
  Link2,
  Link2Off,
  Loader2,
  MapPin,
  Paperclip,
  Send,
  Smartphone,
  X,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { buscarTodas } from "@/lib/buscar-todas";
import { buildWhatsAppLink } from "@/lib/format";
import { linkCliente } from "@/lib/atalhos";
import { COLUNAS_ACAO_IA, COLUNAS_CONVERSA, COLUNAS_CONVERSA_IA, COLUNAS_MENSAGEM, MENSAGENS_POR_VEZ } from "@/lib/carregar-conversas";
import type { AcaoIa } from "@/lib/whatsapp-ia";
import AnaliseIa from "./AnaliseIa";
import {
  MSG_FORA_DA_JANELA,
  PASTA_WHATSAPP,
  agruparPorDia,
  formatarTelefone,
  horaBrasilia,
  janelaAberta,
  mesmoTelefone,
  nomeDaConversa,
  rotuloDia,
  rotuloStatus,
  rotuloTipo,
  tempoDaJanela,
  tipoDoArquivo,
  type ClienteDaConversa,
  type ConversaWa,
  type MensagemWa,
} from "@/lib/whatsapp";
import { mensagemDeErro } from "@/app/(app)/assistente/mensagem-erro";
import ClientPicker, { type ClientOption } from "@/components/ClientPicker";
import MenuAtalhosCliente from "@/components/MenuAtalhosCliente";
import { avisar, confirmar } from "@/components/Dialogos";
import { useSomenteLeitura } from "@/components/SomenteLeitura";
import { Pilula } from "@/components/ui/Visual";
import { useRepetirVisivel } from "../usar-repetir-visivel";

const MAX_ARQUIVO = 16 * 1024 * 1024;

function juntar(atuais: MensagemWa[], novas: MensagemWa[]): MensagemWa[] {
  const mapa = new Map(atuais.map((m) => [m.id, m]));
  for (const m of novas) mapa.set(m.id, m);
  return [...mapa.values()];
}

export default function ConversaClient({
  conversaInicial,
  cliente: clienteInicial,
  mensagensIniciais,
  temMaisInicial,
  hoje,
  acoesIaIniciais = [],
  temIa = false,
}: {
  conversaInicial: ConversaWa;
  cliente: ClienteDaConversa | null;
  mensagensIniciais: MensagemWa[];
  temMaisInicial: boolean;
  hoje: string;
  acoesIaIniciais?: AcaoIa[];
  temIa?: boolean;
}) {
  const somenteLeitura = useSomenteLeitura();
  const supabase = useMemo(() => createClient(), []);
  const [conversa, setConversa] = useState(conversaInicial);
  const [cliente, setCliente] = useState(clienteInicial);
  const [mensagens, setMensagens] = useState(mensagensIniciais);
  const [temMais, setTemMais] = useState(temMaisInicial);
  const [carregandoAntigas, setCarregandoAntigas] = useState(false);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [texto, setTexto] = useState("");
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [erroEnvio, setErroEnvio] = useState<string | null>(null);
  const [ligando, setLigando] = useState(false);
  const [listaClientes, setListaClientes] = useState<ClientOption[] | null>(null);
  const [escolhido, setEscolhido] = useState("");
  const [agora, setAgora] = useState(() => new Date());
  const [acoesIa, setAcoesIa] = useState(acoesIaIniciais);
  const fimRef = useRef<HTMLDivElement>(null);
  const campoRef = useRef<HTMLTextAreaElement>(null);
  const arquivoRef = useRef<HTMLInputElement>(null);
  const primeiraRolagem = useRef(true);

  const nome = nomeDaConversa(conversa, cliente);
  const aberta = janelaAberta(conversa.janela_ate, agora);
  const grupos = useMemo(() => agruparPorDia(mensagens), [mensagens]);
  const linkCelular = buildWhatsAppLink(conversa.telefone);

  // Marca como lida ao abrir e quando chega mensagem nova com a tela aberta.
  useEffect(() => {
    if (somenteLeitura || conversa.nao_lidas <= 0) return;
    supabase.rpc("wa_marcar_lida", { p_conversa: conversa.id }).then(() => {
      setConversa((c) => ({ ...c, nao_lidas: 0 }));
      window.dispatchEvent(new Event("harmonize:pendencias-mudou"));
    });
  }, [conversa.id, conversa.nao_lidas, somenteLeitura, supabase]);

  // Links assinados (24 h) da mídia que ainda não tem.
  useEffect(() => {
    const faltam = mensagens.map((m) => m.midia_path).filter((p): p is string => !!p && !urls[p]);
    if (!faltam.length) return;
    supabase.storage
      .from(PASTA_WHATSAPP)
      .createSignedUrls(faltam, 24 * 3600)
      .then(({ data }) => {
        const novas: Record<string, string> = {};
        for (const d of data ?? []) if (d.path && d.signedUrl) novas[d.path] = d.signedUrl;
        if (Object.keys(novas).length) setUrls((u) => ({ ...u, ...novas }));
      });
  }, [mensagens, urls, supabase]);

  // Rola para o fim ao abrir e quando chega mensagem nova.
  const ultimaId = mensagens.reduce<MensagemWa | null>((a, m) => (!a || m.enviada_em > a.enviada_em ? m : a), null)?.id;
  useEffect(() => {
    fimRef.current?.scrollIntoView({ block: "end", behavior: primeiraRolagem.current ? "auto" : "smooth" });
    primeiraRolagem.current = false;
  }, [ultimaId]);

  const atualizar = useCallback(async () => {
    setAgora(new Date());
    const desde = new Date(Date.now() - 30 * 86400000).toISOString();
    const [c, m, a] = await Promise.all([
      supabase.from("wa_conversas").select(temIa ? COLUNAS_CONVERSA_IA : COLUNAS_CONVERSA).eq("id", conversa.id).maybeSingle(),
      supabase.from("wa_mensagens").select(COLUNAS_MENSAGEM).eq("conversa_id", conversa.id).order("enviada_em", { ascending: false }).limit(MENSAGENS_POR_VEZ),
      temIa
        ? supabase.from("wa_ia_acoes").select(COLUNAS_ACAO_IA).eq("conversa_id", conversa.id).gte("created_at", desde).order("created_at", { ascending: false }).limit(200)
        : Promise.resolve({ data: null }),
    ]);
    if (c.data) setConversa((atual) => ({ ...atual, ...(c.data as unknown as ConversaWa) }));
    if (m.data) setMensagens((atuais) => juntar(atuais, m.data as MensagemWa[]));
    if (a.data) setAcoesIa(a.data as unknown as AcaoIa[]);
  }, [conversa.id, supabase, temIa]);

  function usarResposta(t: string) {
    setTexto(t);
    requestAnimationFrame(() => {
      campoRef.current?.focus();
      campoRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  }
  useRepetirVisivel(atualizar);

  async function verAntigas() {
    const maisAntiga = mensagens.reduce<string | null>((a, m) => (!a || m.enviada_em < a ? m.enviada_em : a), null);
    if (!maisAntiga) return;
    setCarregandoAntigas(true);
    const { data, error } = await supabase
      .from("wa_mensagens")
      .select(COLUNAS_MENSAGEM)
      .eq("conversa_id", conversa.id)
      .lt("enviada_em", maisAntiga)
      .order("enviada_em", { ascending: false })
      .limit(MENSAGENS_POR_VEZ + 1);
    setCarregandoAntigas(false);
    if (error) {
      avisar(`Não consegui carregar as mensagens antigas: ${error.message}`, "erro");
      return;
    }
    const linhas = (data ?? []) as MensagemWa[];
    setTemMais(linhas.length > MENSAGENS_POR_VEZ);
    primeiraRolagem.current = true;
    setMensagens((atuais) => juntar(atuais, linhas.slice(0, MENSAGENS_POR_VEZ)));
  }

  async function enviar() {
    if (enviando || (!texto.trim() && !arquivo)) return;
    setEnviando(true);
    setErroEnvio(null);
    try {
      let midia: { midia_path: string; midia_mime: string; midia_nome: string } | null = null;
      if (arquivo) {
        const ext = (arquivo.name.split(".").pop() ?? "bin").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5) || "bin";
        const caminho = `enviadas/${conversa.id}/${crypto.randomUUID()}.${ext}`;
        const mime = arquivo.type || "application/octet-stream";
        const { error } = await supabase.storage.from(PASTA_WHATSAPP).upload(caminho, arquivo, { contentType: mime });
        if (error) throw new Error(`Não consegui subir o arquivo: ${error.message}`);
        midia = { midia_path: caminho, midia_mime: mime, midia_nome: arquivo.name.slice(0, 200) };
      }
      const { data, error } = await supabase.functions.invoke("whatsapp-enviar", {
        body: { conversa_id: conversa.id, texto: texto.trim() || null, ...(midia ?? {}) },
      });
      if (error) throw new Error(await mensagemDeErro(error, "Não consegui mandar. Confira a internet e tente de novo."));
      if (data?.aviso) avisar(String(data.aviso), "erro");
      setTexto("");
      setArquivo(null);
      await atualizar();
    } catch (e) {
      setErroEnvio(e instanceof Error ? e.message : String(e));
    } finally {
      setEnviando(false);
    }
  }

  function escolherArquivo(f: File | null) {
    if (f && f.size > MAX_ARQUIVO) {
      avisar("Arquivo maior que 16 MB: o WhatsApp não aceita. Mande pelo celular.", "erro");
      return;
    }
    setArquivo(f);
  }

  async function abrirLigar() {
    setLigando(true);
    if (listaClientes) return;
    try {
      const linhas = await buscarTodas<ClientOption>((de, ate) =>
        supabase.from("clients").select("id, name, city, whatsapp").eq("is_test", false).order("name").order("id").range(de, ate)
      );
      setListaClientes(linhas);
    } catch (e) {
      avisar(e instanceof Error ? e.message : String(e), "erro");
      setLigando(false);
    }
  }

  async function ligar(clientId: string | null) {
    const { error } = await supabase.rpc("wa_ligar_cliente", { p_conversa: conversa.id, p_client_id: clientId });
    if (error) {
      avisar(`Não consegui ligar: ${error.message}`, "erro");
      return;
    }
    setConversa((c) => ({ ...c, client_id: clientId }));
    if (clientId) {
      const { data } = await supabase.from("clients").select("id, name, display_name, treatment, whatsapp, address").eq("id", clientId).maybeSingle();
      setCliente((data as ClienteDaConversa) ?? null);
    } else {
      setCliente(null);
    }
    setLigando(false);
    setEscolhido("");
    avisar(clientId ? "Conversa ligada à cliente." : "Conversa desligada da cliente.");
  }

  async function desligar() {
    if (!(await confirmar({ titulo: "Desligar da cliente?", texto: `A conversa deixa de ficar na ficha de ${cliente?.display_name || cliente?.name}.`, confirmar: "Desligar" }))) return;
    await ligar(null);
  }

  async function arquivar() {
    const nova = !conversa.arquivada;
    const { error } = await supabase.rpc("wa_arquivar", { p_conversa: conversa.id, p_arquivada: nova });
    if (error) {
      avisar(`Não consegui: ${error.message}`, "erro");
      return;
    }
    setConversa((c) => ({ ...c, arquivada: nova }));
    avisar(nova ? "Conversa arquivada. Volta sozinha se ela escrever de novo." : "Conversa de volta à lista.");
  }

  const sugeridas = useMemo(
    () => (listaClientes ?? []).filter((c) => mesmoTelefone(c.whatsapp, conversa.telefone)).slice(0, 3),
    [listaClientes, conversa.telefone]
  );

  return (
    <div className="space-y-3">
      <Link href="/conversas" className="inline-flex items-center gap-1 text-sm font-medium text-neutral-500">
        <ChevronLeft size={16} /> Conversas
      </Link>

      <section className="cartao p-4">
        <div className="flex items-start gap-3">
          <span className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-emerald-50 text-base font-bold text-emerald-700">
            {nome.replace(/[^A-Za-zÀ-ú0-9]/g, "").charAt(0).toUpperCase() || "?"}
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[17px] font-bold text-neutral-900">
              {cliente ? (
                <Link href={linkCliente(cliente.id)} className="underline decoration-dotted underline-offset-2">
                  {nome}
                </Link>
              ) : (
                nome
              )}
            </h1>
            <p className="mt-0.5 text-[12.5px] text-neutral-500">
              {conversa.telefone ? formatarTelefone(conversa.telefone) : "Número escondido pela pessoa"}
              {conversa.nome_perfil && cliente ? ` · no WhatsApp: ${conversa.nome_perfil}` : ""}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {aberta ? (
                <Pilula cor="verde" icone={Clock}>
                  Janela aberta · {tempoDaJanela(conversa.janela_ate, agora)}
                </Pilula>
              ) : (
                <Pilula cor="cinza" icone={Clock}>
                  Fora das 24 h
                </Pilula>
              )}
              {conversa.arquivada && <Pilula cor="cinza" icone={Archive}>Arquivada</Pilula>}
            </div>
          </div>
          {cliente && (
            <MenuAtalhosCliente
              clienteId={cliente.id}
              nome={cliente.name}
              nomeCurto={cliente.display_name}
              tratamento={cliente.treatment}
              whatsapp={cliente.whatsapp}
              endereco={cliente.address}
            />
          )}
        </div>

        {!somenteLeitura && (
          <div className="mt-3 flex flex-wrap gap-2">
            {!cliente ? (
              <button
                type="button"
                onClick={abrirLigar}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-neutral-900 px-3 text-[13px] font-semibold text-white"
              >
                <Link2 size={15} /> Ligar a uma cliente
              </button>
            ) : (
              <button
                type="button"
                onClick={desligar}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-white px-3 text-[13px] font-semibold text-neutral-600 ring-1 ring-neutral-200"
              >
                <Link2Off size={15} /> Desligar da cliente
              </button>
            )}
            <button
              type="button"
              onClick={arquivar}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-white px-3 text-[13px] font-semibold text-neutral-600 ring-1 ring-neutral-200"
            >
              {conversa.arquivada ? <ArchiveRestore size={15} /> : <Archive size={15} />}
              {conversa.arquivada ? "Desarquivar" : "Arquivar"}
            </button>
          </div>
        )}

        {ligando && !cliente && (
          <div className="mt-3 rounded-2xl border border-neutral-200 bg-neutral-50 p-3">
            <div className="flex items-center justify-between">
              <p className="text-[13px] font-bold text-neutral-800">Ligar a uma cliente ou lead</p>
              <button type="button" onClick={() => setLigando(false)} aria-label="Fechar" className="p-1 text-neutral-400">
                <X size={16} />
              </button>
            </div>
            {!listaClientes ? (
              <p className="mt-2 flex items-center gap-2 text-[13px] text-neutral-500">
                <Loader2 size={14} className="animate-spin" /> Carregando os cadastros...
              </p>
            ) : (
              <>
                {sugeridas.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    <p className="text-[12px] text-neutral-500">Mesmo WhatsApp no cadastro:</p>
                    {sugeridas.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => ligar(c.id)}
                        className="flex w-full items-center justify-between rounded-xl bg-white px-3 py-2 text-left text-[13px] ring-1 ring-neutral-200"
                      >
                        <span className="truncate font-semibold text-neutral-800">{c.name}</span>
                        <span className="text-[12px] font-bold text-emerald-700">Ligar</span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="mt-2">
                  <ClientPicker
                    clients={listaClientes}
                    value={escolhido}
                    onChange={setEscolhido}
                    onClientCreated={(c) => {
                      setListaClientes((l) => [...(l ?? []), c]);
                      setEscolhido(c.id);
                    }}
                    label="Procurar ou cadastrar"
                  />
                </div>
                <button
                  type="button"
                  disabled={!escolhido}
                  onClick={() => ligar(escolhido)}
                  className="mt-2 w-full rounded-xl bg-neutral-900 py-2.5 text-[13px] font-semibold text-white disabled:opacity-40"
                >
                  Ligar esta conversa
                </button>
              </>
            )}
          </div>
        )}
      </section>

      {temIa && (
        <AnaliseIa
          conversa={conversa}
          acoes={acoesIa}
          onAcaoMudou={(nova) => {
            setAcoesIa((l) => l.map((x) => (x.id === nova.id ? nova : x)));
            if (nova.tipo === "lead_novo" && nova.status === "aplicada") atualizar();
          }}
          onUsar={aberta && !somenteLeitura ? usarResposta : null}
          somenteLeitura={somenteLeitura}
        />
      )}

      <section className="cartao p-3">
        {temMais && (
          <button
            type="button"
            onClick={verAntigas}
            disabled={carregandoAntigas}
            className="mb-2 w-full rounded-xl py-2 text-[12.5px] font-semibold text-neutral-500 ring-1 ring-neutral-200"
          >
            {carregandoAntigas ? "Carregando..." : "Ver mensagens mais antigas"}
          </button>
        )}
        {mensagens.length === 0 && <p className="py-6 text-center text-sm text-neutral-500">Sem mensagens.</p>}
        {grupos.map((g) => (
          <div key={g.dia}>
            <p className="my-2 text-center">
              <span className="rounded-full bg-neutral-100 px-3 py-1 text-[11px] font-bold text-neutral-500">{rotuloDia(g.dia, hoje)}</span>
            </p>
            <div className="space-y-1.5">
              {g.mensagens.map((m) => (
                <Balao key={m.id} m={m} url={m.midia_path ? urls[m.midia_path] : undefined} />
              ))}
            </div>
          </div>
        ))}
        <div ref={fimRef} />
      </section>

      {somenteLeitura ? (
        <p className="text-center text-[12px] text-neutral-500">Modo visualização: dá para ler, não para responder.</p>
      ) : aberta ? (
        <section className="cartao sticky bottom-24 p-2.5 lg:bottom-4">
          {arquivo && (
            <div className="mb-2 flex items-center gap-2 rounded-xl bg-neutral-50 px-3 py-2 text-[12.5px] text-neutral-700">
              <Paperclip size={14} className="flex-shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {rotuloTipo(tipoDoArquivo(arquivo.type || ""))}: {arquivo.name}
              </span>
              <button type="button" onClick={() => setArquivo(null)} aria-label="Tirar arquivo" className="p-1 text-neutral-400">
                <X size={14} />
              </button>
            </div>
          )}
          <div className="flex items-end gap-2">
            <button
              type="button"
              onClick={() => arquivoRef.current?.click()}
              aria-label="Anexar foto ou documento"
              className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl text-neutral-500 ring-1 ring-neutral-200"
            >
              <Paperclip size={18} />
            </button>
            <input
              ref={arquivoRef}
              type="file"
              accept="image/jpeg,image/png,application/pdf,audio/*,.doc,.docx,.xls,.xlsx,.txt"
              className="hidden"
              onChange={(e) => {
                escolherArquivo(e.target.files?.[0] ?? null);
                e.target.value = "";
              }}
            />
            <textarea
              ref={campoRef}
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              rows={Math.min(5, Math.max(1, texto.split("\n").length))}
              maxLength={4096}
              placeholder={arquivo ? "Legenda (opcional)" : "Escreva a mensagem"}
              className="min-h-11 min-w-0 flex-1 resize-none rounded-xl border border-neutral-200 bg-white px-3 py-2.5 text-[15px] outline-none focus:border-emerald-400"
            />
            <button
              type="button"
              onClick={enviar}
              disabled={enviando || (!texto.trim() && !arquivo)}
              aria-label="Mandar"
              className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white disabled:opacity-40"
            >
              {enviando ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />}
            </button>
          </div>
          {erroEnvio && <p className="mt-1.5 px-1 text-[12px] text-rose-700">{erroEnvio}</p>}
        </section>
      ) : (
        <section className="cartao p-4">
          <p className="text-[13px] text-neutral-600">{MSG_FORA_DA_JANELA}</p>
          {linkCelular && (
            <a
              href={linkCelular}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-white px-3 text-[13px] font-semibold text-emerald-700 ring-1 ring-emerald-200"
            >
              <ExternalLink size={15} /> Abrir no WhatsApp do celular
            </a>
          )}
        </section>
      )}
    </div>
  );
}

function Balao({ m, url }: { m: MensagemWa; url?: string }) {
  const saida = m.direcao === "saida";
  const apagada = !!m.apagada_em;
  const legenda = m.texto && m.tipo !== "texto" && m.tipo !== "localizacao" && m.tipo !== "outro" ? m.texto : null;
  return (
    <div className={`flex ${saida ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[85%] rounded-2xl px-3 py-2 text-[14.5px] leading-snug ${
          saida ? "rounded-br-md bg-emerald-100 text-neutral-900" : "rounded-bl-md bg-white text-neutral-900 ring-1 ring-neutral-200"
        }`}
      >
        {m.origem === "celular" && (
          <p className="mb-0.5 flex items-center gap-1 text-[10.5px] font-bold text-emerald-800">
            <Smartphone size={11} /> pelo celular
          </p>
        )}
        {apagada && <p className="mb-0.5 text-[11px] font-semibold italic text-neutral-500">Mensagem apagada no WhatsApp</p>}
        <div className={apagada ? "opacity-50" : ""}>
          <Midia m={m} url={url} />
          {m.tipo === "localizacao" && m.texto && (
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(m.texto)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 font-semibold text-emerald-800 underline"
            >
              <MapPin size={15} /> {m.texto}
            </a>
          )}
          {(m.tipo === "texto" || m.tipo === "outro" || m.tipo === "modelo") && m.texto && <p className="whitespace-pre-wrap break-words">{m.texto}</p>}
          {legenda && <p className="mt-1 whitespace-pre-wrap break-words">{legenda}</p>}
          {!m.texto && (m.tipo === "texto" || m.tipo === "outro") && <p className="italic text-neutral-500">{rotuloTipo(m.tipo)} sem texto</p>}
        </div>
        <p className="mt-0.5 flex items-center justify-end gap-1 text-[10.5px] text-neutral-500">
          {m.editada_em && <span>editada ·</span>}
          {horaBrasilia(m.enviada_em)}
          {saida && <StatusIcone m={m} />}
        </p>
        {saida && m.status === "falhou" && (
          <p className="mt-0.5 flex items-start gap-1 text-[11px] text-rose-700">
            <AlertCircle size={12} className="mt-0.5 flex-shrink-0" /> {rotuloStatus("falhou")}
            {m.erro ? `: ${m.erro}` : ""}
          </p>
        )}
      </div>
    </div>
  );
}

function StatusIcone({ m }: { m: MensagemWa }) {
  const titulo = rotuloStatus(m.status);
  if (m.status === "lida") return <CheckCheck size={14} className="text-sky-600" aria-label={titulo} />;
  if (m.status === "entregue") return <CheckCheck size={14} aria-label={titulo} />;
  if (m.status === "falhou") return <AlertCircle size={13} className="text-rose-600" aria-label={titulo} />;
  return <Check size={14} aria-label={titulo} />;
}

function Midia({ m, url }: { m: MensagemWa; url?: string }) {
  if (!["imagem", "audio", "documento", "video", "figurinha"].includes(m.tipo)) return null;
  if (!m.midia_path) {
    return (
      <p className="flex items-center gap-1.5 text-[12.5px] italic text-neutral-500">
        <FileText size={14} /> {rotuloTipo(m.tipo)}
        {m.midia_erro ? `: ${m.midia_erro}` : ": chegando..."}
      </p>
    );
  }
  if (!url) return <p className="text-[12.5px] italic text-neutral-500">Carregando {rotuloTipo(m.tipo).toLowerCase()}...</p>;
  if (m.tipo === "imagem" || m.tipo === "figurinha") {
    return (
      <a href={url} target="_blank" rel="noopener noreferrer">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt={rotuloTipo(m.tipo)} loading="lazy" className={`rounded-xl ${m.tipo === "figurinha" ? "max-h-32" : "max-h-72 w-full object-cover"}`} />
      </a>
    );
  }
  if (m.tipo === "audio") return <audio controls preload="none" src={url} className="w-60 max-w-full" />;
  if (m.tipo === "video") return <video controls preload="none" src={url} className="max-h-72 w-full rounded-xl" />;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 rounded-xl bg-white/60 px-2.5 py-2 ring-1 ring-neutral-200">
      <FileText size={18} className="flex-shrink-0 text-neutral-500" />
      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{m.midia_nome ?? "Documento"}</span>
    </a>
  );
}
