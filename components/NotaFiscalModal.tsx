"use client";

// Janela da nota fiscal (14/12/2026, pedido do dono): registrar a nota de uma
// locação (pedida, emitida, não precisa ou cancelada), com número, data de
// emissão, valor e observação; anexar o PDF (ou foto) e o XML; abrir o anexo;
// mandar o PDF à cliente (Compartilhar do celular) e marcar como mandada;
// apagar a nota. Grava por salvar_nota_fiscal, anexar_nota_fiscal,
// marcar_nota_enviada e excluir_nota_fiscal. Regras em lib/notas-fiscais.ts.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Eye, FileCode2, FileText, Loader2, Paperclip, Receipt, Send, Trash2, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { confirmar, avisar } from "@/components/Dialogos";
import { hojeLocal } from "@/lib/period";
import { formatCurrency } from "@/lib/format";
import { saudacaoCurta } from "@/lib/saudacao";
import { buildWhatsAppLink } from "@/lib/format";
import {
  caminhoAnexo,
  ehFaltaSqlNotas,
  mensagemNotaParaCliente,
  mimeDoAnexo,
  MSG_FALTA_SQL_NOTAS,
  nomeParaCliente,
  problemaNota,
  TAMANHO_MAXIMO_ANEXO,
  tipoDoAnexo,
  type NotaFiscal,
  type StatusNota,
  type TipoAnexo,
} from "@/lib/notas-fiscais";

const PASTA = "notas-fiscais";

export interface ClienteDaNota {
  id: string;
  name: string;
  treatment?: string | null;
  display_name?: string | null;
  whatsapp?: string | null;
}

const OPCOES: { valor: StatusNota; rotulo: string }[] = [
  { valor: "emitida", rotulo: "Emitida" },
  { valor: "pedida", rotulo: "Pedida" },
  { valor: "dispensada", rotulo: "Não precisa" },
  { valor: "cancelada", rotulo: "Cancelada" },
];

function lerValor(t: string): number | null {
  const limpo = t.replace(/[^\d,.-]/g, "");
  if (!limpo) return null;
  const n = Number(limpo.includes(",") ? limpo.replace(/\./g, "").replace(",", ".") : limpo);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}

function valorTexto(v: number | null | undefined): string {
  return v == null ? "" : v.toFixed(2).replace(".", ",");
}

export default function NotaFiscalModal({
  nota,
  cliente,
  rentalId,
  valorPadrao,
  periodo,
  statusInicial,
  onClose,
  onMudou,
}: {
  nota: NotaFiscal | null;
  cliente: ClienteDaNota;
  rentalId: string | null;
  valorPadrao: number | null;
  /** "10/12/2026" ou "10/12/2026 a 12/12/2026", para a mensagem à cliente. */
  periodo: string;
  statusInicial?: StatusNota;
  onClose: () => void;
  onMudou: () => void;
}) {
  const supabase = createClient();
  const hoje = hojeLocal();
  const [atual, setAtual] = useState<NotaFiscal | null>(nota);
  const [status, setStatus] = useState<StatusNota>(nota?.status ?? statusInicial ?? "emitida");
  const [numero, setNumero] = useState(nota?.numero ?? "");
  const [dataEmissao, setDataEmissao] = useState(nota?.data_emissao ?? (nota ? "" : hoje));
  const [valor, setValor] = useState(valorTexto(nota?.valor ?? valorPadrao));
  const [observacao, setObservacao] = useState(nota?.observacao ?? "");
  const [salvando, setSalvando] = useState(false);
  const [enviandoAnexo, setEnviandoAnexo] = useState<TipoAnexo | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [arquivoBaixado, setArquivoBaixado] = useState<File | null>(null);
  const inputArquivo = useRef<HTMLInputElement>(null);
  const inputXml = useRef<HTMLInputElement>(null);

  // Baixa o PDF antes, para o "Mandar à cliente" abrir o Compartilhar no mesmo toque.
  useEffect(() => {
    let vivo = true;
    setArquivoBaixado(null);
    if (!atual?.arquivo_path) return;
    supabase.storage
      .from(PASTA)
      .download(atual.arquivo_path)
      .then(({ data }) => {
        if (!vivo || !data) return;
        setArquivoBaixado(new File([data], nomeParaCliente(atual, cliente.display_name || cliente.name), { type: data.type || mimeDoAnexo(atual.arquivo_nome ?? "", "") }));
      });
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atual?.arquivo_path]);

  async function recarregar(id: string) {
    const { data } = await supabase.from("notas_fiscais").select("*").eq("id", id).maybeSingle();
    if (data) setAtual(data as NotaFiscal);
  }

  /** Salva e devolve o id (cria a nota se ainda não existe). */
  async function salvar(fechar: boolean): Promise<string | null> {
    setErro(null);
    const v = lerValor(valor);
    if (Number.isNaN(v)) {
      setErro("Valor inválido.");
      return null;
    }
    const problema = problemaNota({ status, numero, dataEmissao, valor: v, hoje });
    if (problema) {
      setErro(problema);
      return null;
    }
    setSalvando(true);
    const { data, error } = await supabase.rpc("salvar_nota_fiscal", {
      p_id: atual?.id ?? null,
      p_client_id: cliente.id,
      p_rental_id: rentalId,
      p_status: status,
      p_valor: v,
      p_numero: numero.trim() || null,
      p_data_emissao: dataEmissao || null,
      p_observacao: observacao.trim() || null,
    });
    setSalvando(false);
    if (error) {
      setErro(ehFaltaSqlNotas(error) || /salvar_nota_fiscal/.test(error.message) ? MSG_FALTA_SQL_NOTAS : error.message);
      return null;
    }
    const id = data as string;
    onMudou();
    if (fechar) {
      avisar("Nota fiscal salva.");
      onClose();
    } else await recarregar(id);
    return id;
  }

  async function anexar(arquivo: File, esperado: TipoAnexo) {
    setErro(null);
    const tipo = tipoDoAnexo(arquivo.name, arquivo.type);
    if (!tipo || tipo !== esperado) {
      setErro(esperado === "xml" ? "Escolha o arquivo XML da nota." : "Escolha o PDF ou a foto da nota.");
      return;
    }
    if (arquivo.size > TAMANHO_MAXIMO_ANEXO) {
      setErro("Arquivo maior que 10 MB.");
      return;
    }
    // Nota nova: salva antes para ter onde guardar o arquivo.
    const id = atual?.id ?? (await salvar(false));
    if (!id) return;
    setEnviandoAnexo(tipo);
    const caminho = caminhoAnexo(id, tipo, arquivo.name);
    const { error: erroUp } = await supabase.storage
      .from(PASTA)
      .upload(caminho, arquivo, { contentType: mimeDoAnexo(arquivo.name, arquivo.type), upsert: false });
    if (erroUp) {
      setEnviandoAnexo(null);
      setErro(/bucket/i.test(erroUp.message) ? MSG_FALTA_SQL_NOTAS : `Não foi possível subir o arquivo: ${erroUp.message}`);
      return;
    }
    const { data: antigo, error } = await supabase.rpc("anexar_nota_fiscal", { p_id: id, p_tipo: tipo, p_path: caminho, p_nome: arquivo.name });
    if (error) {
      await supabase.storage.from(PASTA).remove([caminho]);
      setEnviandoAnexo(null);
      setErro(error.message);
      return;
    }
    if (antigo) await supabase.storage.from(PASTA).remove([antigo as string]);
    setEnviandoAnexo(null);
    await recarregar(id);
    onMudou();
  }

  async function tirarAnexo(tipo: TipoAnexo) {
    if (!atual) return;
    const ok = await confirmar({ titulo: tipo === "xml" ? "Tirar o XML?" : "Tirar o PDF da nota?", confirmar: "Tirar", perigo: true });
    if (!ok) return;
    const { data: antigo, error } = await supabase.rpc("anexar_nota_fiscal", { p_id: atual.id, p_tipo: tipo, p_path: null, p_nome: null });
    if (error) {
      setErro(error.message);
      return;
    }
    if (antigo) await supabase.storage.from(PASTA).remove([antigo as string]);
    await recarregar(atual.id);
    onMudou();
  }

  async function abrir(caminho: string) {
    // Janela aberta no toque (o Safari bloqueia a aberta depois de esperar).
    const janela = window.open("", "_blank");
    const { data, error } = await supabase.storage.from(PASTA).createSignedUrl(caminho, 3600);
    if (error || !data) {
      janela?.close();
      setErro("Não foi possível abrir o arquivo.");
      return;
    }
    if (janela) janela.location.href = data.signedUrl;
    else window.location.href = data.signedUrl;
  }

  async function marcarEnviada(enviada: boolean) {
    if (!atual) return;
    const { error } = await supabase.rpc("marcar_nota_enviada", { p_id: atual.id, p_enviada: enviada });
    if (error) {
      setErro(error.message);
      return;
    }
    await recarregar(atual.id);
    onMudou();
  }

  async function mandarCliente() {
    if (!atual) return;
    const texto = mensagemNotaParaCliente(
      saudacaoCurta({ name: cliente.name, treatment: cliente.treatment, displayName: cliente.display_name }),
      atual.numero,
      periodo
    );
    try {
      await navigator.clipboard?.writeText(texto);
    } catch {
      // sem área de transferência
    }
    if (arquivoBaixado && "canShare" in navigator && navigator.canShare({ files: [arquivoBaixado] })) {
      try {
        await navigator.share({ files: [arquivoBaixado], text: texto });
        await marcarEnviada(true);
        return;
      } catch (e) {
        if ((e as Error)?.name === "AbortError") return;
      }
    }
    // Sem Compartilhar com arquivo: baixa o PDF e abre a conversa dela para anexar.
    if (arquivoBaixado) {
      const url = URL.createObjectURL(arquivoBaixado);
      const a = document.createElement("a");
      a.href = url;
      a.download = arquivoBaixado.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    const link = buildWhatsAppLink(cliente.whatsapp, texto);
    if (link) window.open(link, "_blank");
    const ok = await confirmar({ titulo: "Você mandou a nota para a cliente?", confirmar: "Sim, mandei", cancelar: "Ainda não" });
    if (ok) await marcarEnviada(true);
  }

  async function apagar() {
    if (!atual) return;
    const ok = await confirmar({
      titulo: "Apagar esta nota fiscal?",
      texto: "Apaga o registro e os anexos guardados no app. Use para registro feito por engano; nota cancelada de verdade, marque como Cancelada.",
      confirmar: "Apagar",
      perigo: true,
    });
    if (!ok) return;
    const { data, error } = await supabase.rpc("excluir_nota_fiscal", { p_id: atual.id });
    if (error) {
      setErro(error.message);
      return;
    }
    const caminhos = (data as string[] | null) ?? [];
    if (caminhos.length) await supabase.storage.from(PASTA).remove(caminhos);
    onMudou();
    avisar("Nota apagada.");
    onClose();
  }

  const pedeDados = status === "emitida";

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="flex items-center gap-2 text-base font-bold text-neutral-900">
              <Receipt size={18} className="text-brand-teal-dark" /> {atual ? "Nota fiscal" : "Registrar nota fiscal"}
            </p>
            <p className="mt-0.5 text-[12.5px] text-neutral-500">
              {cliente.display_name || cliente.name} · {rentalId ? `locação de ${periodo}` : "nota avulsa"}
              {valorPadrao ? ` · ${formatCurrency(valorPadrao)}` : ""}
            </p>
          </div>
          <button onClick={onClose} aria-label="Fechar" className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100">
            <X size={18} />
          </button>
        </div>

        <p className="mt-4 text-xs font-semibold text-neutral-600">Situação</p>
        <div className="mt-1.5 grid grid-cols-4 gap-1.5">
          {OPCOES.map((o) => (
            <button
              key={o.valor}
              type="button"
              onClick={() => setStatus(o.valor)}
              className={`min-h-10 rounded-xl border px-1 text-[12.5px] font-medium ${
                status === o.valor ? "border-brand-teal bg-brand-teal/10 text-brand-teal-dark" : "border-neutral-200 text-neutral-600"
              }`}
            >
              {o.rotulo}
            </button>
          ))}
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2">
          <label className="text-xs font-semibold text-neutral-600">
            Número{pedeDados ? " *" : ""}
            <input
              value={numero}
              onChange={(e) => setNumero(e.target.value)}
              inputMode="numeric"
              placeholder="Ex.: 1234"
              className="mt-1 w-full rounded-xl border border-neutral-200 px-3 py-2.5 text-sm font-normal"
            />
          </label>
          <label className="text-xs font-semibold text-neutral-600">
            Data de emissão{pedeDados ? " *" : ""}
            <input
              type="date"
              value={dataEmissao}
              max={hoje}
              onChange={(e) => setDataEmissao(e.target.value)}
              className="mt-1 w-full rounded-xl border border-neutral-200 px-3 py-2.5 text-sm font-normal"
            />
          </label>
        </div>
        <label className="mt-2 block text-xs font-semibold text-neutral-600">
          Valor da nota (R$){pedeDados ? " *" : ""}
          <input
            value={valor}
            onChange={(e) => setValor(e.target.value)}
            inputMode="decimal"
            placeholder="0,00"
            className="mt-1 w-full rounded-xl border border-neutral-200 px-3 py-2.5 text-sm font-normal"
          />
        </label>
        <label className="mt-2 block text-xs font-semibold text-neutral-600">
          Observação
          <textarea
            value={observacao}
            onChange={(e) => setObservacao(e.target.value)}
            rows={2}
            maxLength={500}
            placeholder="Opcional"
            className="mt-1 w-full rounded-xl border border-neutral-200 px-3 py-2 text-sm font-normal"
          />
        </label>

        <p className="mt-4 text-xs font-semibold text-neutral-600">Anexos</p>
        <div className="mt-1.5 space-y-2">
          <AnexoLinha
            icone={<FileText size={16} />}
            rotulo="PDF ou foto da nota"
            nome={atual?.arquivo_nome ?? null}
            enviando={enviandoAnexo === "arquivo"}
            onEscolher={() => inputArquivo.current?.click()}
            onAbrir={atual?.arquivo_path ? () => abrir(atual.arquivo_path!) : undefined}
            onTirar={atual?.arquivo_path ? () => tirarAnexo("arquivo") : undefined}
          />
          <AnexoLinha
            icone={<FileCode2 size={16} />}
            rotulo="XML (opcional)"
            nome={atual?.xml_nome ?? null}
            enviando={enviandoAnexo === "xml"}
            onEscolher={() => inputXml.current?.click()}
            onAbrir={atual?.xml_path ? () => abrir(atual.xml_path!) : undefined}
            onTirar={atual?.xml_path ? () => tirarAnexo("xml") : undefined}
          />
        </div>
        <input
          ref={inputArquivo}
          type="file"
          accept="application/pdf,image/jpeg,image/png,image/webp,.pdf"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) anexar(f, "arquivo");
          }}
        />
        <input
          ref={inputXml}
          type="file"
          accept=".xml,application/xml,text/xml"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) anexar(f, "xml");
          }}
        />

        {atual?.status === "emitida" && (
          <div className="mt-4 rounded-2xl bg-neutral-50 p-3">
            {atual.enviada_cliente_em ? (
              <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-emerald-700">
                <Check size={15} /> Mandada à cliente em {new Date(atual.enviada_cliente_em).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}
                <button onClick={() => marcarEnviada(false)} className="ml-auto text-[11.5px] font-normal text-neutral-500 underline">
                  desfazer
                </button>
              </p>
            ) : (
              <p className="text-[12.5px] text-neutral-600">Ainda não mandada à cliente.</p>
            )}
            <div className="mt-2 flex gap-2">
              <button
                onClick={mandarCliente}
                disabled={!!atual.arquivo_path && !arquivoBaixado}
                className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-sm font-semibold text-white disabled:opacity-60"
              >
                <Send size={15} /> {atual.arquivo_path && !arquivoBaixado ? "Preparando o PDF..." : "Mandar à cliente"}
              </button>
              {!atual.enviada_cliente_em && (
                <button onClick={() => marcarEnviada(true)} className="min-h-11 rounded-xl border border-neutral-200 px-3 text-[12.5px] text-neutral-700">
                  Já mandei
                </button>
              )}
            </div>
            {!atual.arquivo_path && <p className="mt-1.5 text-[11.5px] text-neutral-500">Anexe o PDF para ele ir junto.</p>}
          </div>
        )}

        {erro && <p className="mt-3 rounded-xl bg-red-50 p-2.5 text-[12.5px] text-red-700">{erro}</p>}

        <div className="mt-4 flex gap-2">
          {atual && (
            <button onClick={apagar} aria-label="Apagar nota" className="flex min-h-12 items-center justify-center rounded-2xl border border-neutral-200 px-3.5 text-red-600">
              <Trash2 size={17} />
            </button>
          )}
          <button
            onClick={() => salvar(true)}
            disabled={salvando}
            className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-neutral-900 px-4 text-sm font-semibold text-white disabled:opacity-60"
          >
            {salvando ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />} Salvar
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

function AnexoLinha({
  icone,
  rotulo,
  nome,
  enviando,
  onEscolher,
  onAbrir,
  onTirar,
}: {
  icone: React.ReactNode;
  rotulo: string;
  nome: string | null;
  enviando: boolean;
  onEscolher: () => void;
  onAbrir?: () => void;
  onTirar?: () => void;
}) {
  return (
    <div className="flex items-center gap-2 rounded-xl border border-neutral-200 px-3 py-2">
      <span className="text-neutral-500">{icone}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[12.5px] font-medium text-neutral-800">{rotulo}</p>
        <p className="truncate text-[11.5px] text-neutral-500">{enviando ? "Enviando..." : nome ?? "Nenhum arquivo"}</p>
      </div>
      {onAbrir && (
        <button onClick={onAbrir} aria-label="Abrir" className="rounded-lg p-2 text-brand-teal-dark hover:bg-neutral-100">
          <Eye size={16} />
        </button>
      )}
      {onTirar && (
        <button onClick={onTirar} aria-label="Tirar" className="rounded-lg p-2 text-neutral-500 hover:bg-neutral-100">
          <X size={16} />
        </button>
      )}
      <button
        onClick={onEscolher}
        disabled={enviando}
        className="flex items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-[12px] font-medium text-neutral-700 disabled:opacity-60"
      >
        {enviando ? <Loader2 size={13} className="animate-spin" /> : <Paperclip size={13} />} {nome ? "Trocar" : "Anexar"}
      </button>
    </div>
  );
}
