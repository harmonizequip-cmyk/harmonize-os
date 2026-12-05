"use client";

// Pré-reserva no portal (05/12/2026, pedido do dono): mostra o Pix da taxa de
// reserva (chave padrão de Configurações > Contas PIX) e o botão para mandar o
// comprovante no WhatsApp da Harmonize. Ao mandar, grava informar_pagamento_taxa
// e o dono recebe o aviso no celular; quem confirma a taxa continua sendo ele.

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Copy, Loader2, MessageCircle, Paperclip, Send } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { avisar } from "@/components/Dialogos";
import { buildWhatsAppLink } from "@/lib/format";
import { mensagemComprovanteTaxa, reais, type MinhaReserva } from "@/lib/pedidos-data";
import { pixCopiaECola } from "@/lib/pix";

function quando(iso: string) {
  return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}

export default function PagarTaxaReserva({ r, whatsappHarmonize, demo = false }: { r: MinhaReserva; whatsappHarmonize: string | null; demo?: boolean }) {
  const router = useRouter();
  const entrada = useRef<HTMLInputElement>(null);
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [avisadoEm, setAvisadoEm] = useState<string | null>(r.comprovante_em ?? null);
  const texto = mensagemComprovanteTaxa(r);
  const linkZap = buildWhatsAppLink(whatsappHarmonize, texto);
  const valor = r.taxa_valor ? Number(r.taxa_valor) : null;
  const codigo = r.pix && valor ? pixCopiaECola({ chave: r.pix.chave, tipo: r.pix.tipo, nome: r.pix.titular, cidade: r.pix.cidade, valor }) : null;

  async function copiarCodigo() {
    if (!codigo) return;
    try {
      await navigator.clipboard.writeText(codigo);
      avisar("Pix copia e cola copiado. Abra o app do banco, escolha Pix copia e cola e cole: o valor já vem preenchido.");
    } catch {
      avisar("Não consegui copiar. Use a chave PIX abaixo.", "erro");
    }
  }

  async function copiar() {
    if (!r.pix) return;
    try {
      await navigator.clipboard.writeText(r.pix.chave);
      avisar("Chave PIX copiada.");
    } catch {
      avisar(`Chave PIX: ${r.pix.chave}`, "info");
    }
  }

  async function informar() {
    if (demo) {
      setAvisadoEm(new Date().toISOString());
      return;
    }
    const supabase = createClient();
    const { error } = await supabase.rpc("informar_pagamento_taxa", { p_event_id: r.id });
    if (error) {
      avisar(/informar_pagamento_taxa|does not exist|schema cache/i.test(error.message) ? "Mande o comprovante pelo WhatsApp da Harmonize." : error.message, "erro");
      return;
    }
    await supabase.functions.invoke("cadastro-cliente", { body: { acao: "comprovante-taxa", evento: r.id } }).catch(() => null);
    setAvisadoEm(new Date().toISOString());
    router.refresh();
  }

  // Tocar em "Mandar": o Compartilhar abre na hora (o celular exige o toque), e o aviso ao dono sai junto.
  async function mandar() {
    if (!arquivo) return;
    setEnviando(true);
    const dados = { files: [arquivo], text: texto };
    const podeCompartilhar = typeof navigator !== "undefined" && !!navigator.canShare && navigator.canShare(dados);
    const compartilhar = podeCompartilhar ? navigator.share(dados).then(() => true, () => false) : Promise.resolve(false);
    if (!podeCompartilhar) {
      if (linkZap) window.open(linkZap, "_blank", "noopener");
      avisar("Anexe o comprovante na conversa do WhatsApp e envie.", "info");
    }
    const [foi] = await Promise.all([compartilhar, podeCompartilhar ? Promise.resolve() : informar()]);
    if (podeCompartilhar && foi) await informar();
    setEnviando(false);
    if (podeCompartilhar && !foi) return;
    setArquivo(null);
  }

  return (
    <div className="mt-2 space-y-2 rounded-xl border border-amber-200 bg-white p-3">
      <p className="text-sm font-semibold text-neutral-900">
        Para garantir sua data, faça o Pix{valor ? ` de ${reais(valor)}` : " da taxa de reserva"}:
      </p>
      {codigo && (
        <div className="space-y-1">
          <button onClick={copiarCodigo} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-neutral-900 px-4 text-sm font-bold text-white">
            <Copy size={17} /> Copiar Pix copia e cola ({reais(valor!)})
          </button>
          <p className="text-[11px] text-neutral-500">No app do banco: Pix, Pix copia e cola, colar. O valor já vem preenchido. Se não der, use a chave abaixo.</p>
        </div>
      )}
      {r.pix ? (
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <p className="break-all text-sm font-bold text-neutral-900">{r.pix.chave}</p>
            <p className="text-xs text-neutral-500">{r.pix.titular}</p>
          </div>
          <button onClick={copiar} className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-neutral-300 px-3 text-sm font-semibold text-neutral-700">
            <Copy size={15} /> Copiar chave
          </button>
        </div>
      ) : (
        <p className="text-xs text-neutral-600">Peça a chave PIX à Harmonize no WhatsApp.</p>
      )}

      {avisadoEm && (
        <p className="flex items-start gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-2 text-xs text-emerald-900">
          <CheckCircle2 size={14} className="mt-0.5 flex-shrink-0 text-emerald-600" />
          Você avisou em {quando(avisadoEm)}. A Harmonize vai conferir o comprovante e confirmar sua reserva.
        </p>
      )}

      <input
        ref={entrada}
        type="file"
        accept="image/*,application/pdf"
        className="hidden"
        onChange={(e) => {
          setArquivo(e.target.files?.[0] ?? null);
          e.target.value = "";
        }}
      />
      {arquivo ? (
        <div className="space-y-2">
          <p className="flex items-center gap-1.5 truncate text-xs text-neutral-600">
            <Paperclip size={13} /> {arquivo.name}
          </p>
          <button onClick={mandar} disabled={enviando} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#25D366] px-4 text-sm font-bold text-white disabled:opacity-60">
            {enviando ? <Loader2 size={17} className="animate-spin" /> : <Send size={17} />} Mandar para a Harmonize no WhatsApp
          </button>
          <button onClick={() => setArquivo(null)} className="w-full text-xs font-semibold text-neutral-500">
            Trocar o arquivo
          </button>
        </div>
      ) : (
        <button onClick={() => entrada.current?.click()} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand-gradient px-4 text-sm font-bold text-white">
          <Paperclip size={17} /> {avisadoEm ? "Mandar o comprovante de novo" : "Já paguei: enviar comprovante"}
        </button>
      )}
      {linkZap && !arquivo && (
        <a href={linkZap} target="_blank" rel="noopener noreferrer" onClick={() => informar()} className="flex items-center justify-center gap-1.5 text-xs font-semibold text-neutral-500">
          <MessageCircle size={13} /> Prefiro abrir a conversa e anexar lá
        </a>
      )}
    </div>
  );
}
