"use client";

// Artes do programa de indicação (03/12/2026, pedido do dono): "Para a cliente"
// (explica os 10%, 15% e 20%) e "Para a colega" (o presente de 10% com o nome de
// quem indicou, para a cliente encaminhar). Com cliente (ficha), o texto já leva
// o link dela. Desenho em lib/indicacao-arte.ts.

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Download, Gift, Megaphone, Send, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { buildWhatsAppLink } from "@/lib/format";
import { saudacaoCurta, variaveisDaPessoa } from "@/lib/saudacao";
import { mensagemConviteColega, mensagemLinkIndicacao } from "@/lib/indicacao";
import { carregarLogoBranca, desenharArteIndicacao, type TipoArteIndicacao } from "@/lib/indicacao-arte";

export interface ClienteArteIndicacao {
  id: string;
  name: string | null;
  treatment?: string | null;
  display_name?: string | null;
  whatsapp?: string | null;
}

export default function ArteIndicacaoModal({ cliente, onClose }: { cliente?: ClienteArteIndicacao | null; onClose: () => void }) {
  const [tipo, setTipo] = useState<TipoArteIndicacao>("programa");
  const [montado, setMontado] = useState(false);
  const [logo, setLogo] = useState<HTMLImageElement | null | undefined>(undefined);
  const [url, setUrl] = useState<string | null>(null);
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [nota, setNota] = useState<string | null>(null);
  const pessoa = cliente ? { name: cliente.name, treatment: cliente.treatment, displayName: cliente.display_name } : null;
  const [deQuem, setDeQuem] = useState(pessoa ? variaveisDaPessoa(pessoa).nome : "");

  useEffect(() => {
    setMontado(true);
    carregarLogoBranca().then(setLogo);
    if (cliente?.id) {
      createClient()
        .rpc("codigo_indicacao_cliente", { p_client_id: cliente.id })
        .then(({ data }) => {
          if (data) setLink(`${window.location.origin}/indicacao/${data as string}`);
        });
    }
  }, [cliente?.id]);

  useEffect(() => {
    if (logo === undefined) return;
    setUrl(null);
    setArquivo(null);
    const t = setTimeout(() => {
      const canvas = desenharArteIndicacao(tipo, logo, deQuem.trim() || null);
      setUrl(canvas.toDataURL("image/png"));
      canvas.toBlob((b) => b && setArquivo(new File([b], nomeArquivo(tipo), { type: "image/png" })), "image/png");
    }, 250);
    return () => clearTimeout(t);
  }, [tipo, logo, deQuem]);

  const saudacao = pessoa ? saudacaoCurta(pessoa) : "Olá!";
  const mensagem =
    tipo === "programa"
      ? mensagemLinkIndicacao(saudacao, link)
      : link
        ? `${saudacao} Fiz esta arte para você mandar às suas colegas. Encaminhe a imagem junto com este texto:\n\n${mensagemConviteColega(link)}`
        : `${saudacao} Fiz esta arte para você mandar às suas colegas, junto com o seu link de indicação.`;

  function baixar() {
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    a.download = nomeArquivo(tipo);
    a.click();
  }

  async function mandar() {
    if (!arquivo) return;
    setNota(null);
    if ("canShare" in navigator && navigator.canShare({ files: [arquivo] })) {
      try {
        navigator.clipboard?.writeText(mensagem).catch(() => undefined);
        await navigator.share({ files: [arquivo], text: mensagem });
        return;
      } catch (e) {
        if ((e as Error)?.name === "AbortError") return;
      }
    }
    baixar();
    const wa = buildWhatsAppLink(cliente?.whatsapp, mensagem);
    if (wa) {
      window.open(wa, "_blank");
      setNota("Baixei a imagem e abri a conversa com o texto pronto. Falta só anexar a imagem.");
    } else {
      await navigator.clipboard?.writeText(mensagem).catch(() => undefined);
      setNota("Baixei a imagem e copiei o texto. Mande pelo WhatsApp.");
    }
  }

  if (!montado) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-neutral-900">Divulgar a indicação{cliente?.name ? ` para ${variaveisDaPessoa(pessoa!).nome || cliente.name}` : ""}</h2>
            <p className="text-xs text-neutral-500">Uma arte explica o programa; a outra é o presente que ela manda às colegas.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Fechar" className="rounded-full p-1.5 text-neutral-400">
            <X size={18} />
          </button>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-1 rounded-2xl bg-neutral-100 p-1">
          {(
            [
              { id: "programa", rotulo: "Para a cliente", Icone: Megaphone },
              { id: "presente", rotulo: "Para a colega", Icone: Gift },
            ] as const
          ).map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setTipo(a.id)}
              className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-bold ${tipo === a.id ? "bg-white text-neutral-900 shadow-sm" : "text-neutral-500"}`}
            >
              <a.Icone size={14} /> {a.rotulo}
            </button>
          ))}
        </div>

        {tipo === "presente" && (
          <label className="mt-3 block text-xs font-medium text-neutral-600">
            Nome de quem indica (sai na arte)
            <input
              value={deQuem}
              onChange={(e) => setDeQuem(e.target.value.slice(0, 40))}
              placeholder="Vazio: “Uma colega indicou você”"
              className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            />
          </label>
        )}

        <div className="mt-3">
          {url ? (
            <img src={url} alt="Arte do programa de indicação" className="w-full rounded-xl border border-neutral-200" />
          ) : (
            <p className="py-16 text-center text-sm text-neutral-400">Montando a arte...</p>
          )}
        </div>
        <p className="mt-3 whitespace-pre-line rounded-xl bg-neutral-50 p-3 text-xs text-neutral-600">{mensagem}</p>
        {nota && <p className="mt-2 text-xs text-brand-teal">{nota}</p>}
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={baixar} disabled={!url} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-neutral-300 py-2.5 text-sm font-medium text-neutral-600 disabled:opacity-50">
            <Download size={15} /> Baixar
          </button>
          <button type="button" onClick={mandar} disabled={!arquivo} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-brand-gradient py-2.5 text-sm font-medium text-white disabled:opacity-50">
            <Send size={15} /> Mandar
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

const nomeArquivo = (t: TipoArteIndicacao) => (t === "programa" ? "programa-indicacao-harmonize.png" : "presente-indicacao-harmonize.png");
