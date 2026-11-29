"use client";

// "Enviar ficha" (pedido do dono, 29/11/2026): gera no aparelho o PDF da ficha
// do planejamento daquela sessão (áreas e disparos, sem precisar de
// assinatura) e pergunta para quem vai: o paciente ou a cliente (clínica).
// Abre o Compartilhar do celular com o texto pronto; sem compartilhar arquivo,
// baixa o PDF e abre a conversa de quem foi escolhido para anexar.

import { useState } from "react";
import { FileText, Loader2, Send, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { avisar } from "@/components/Dialogos";
import { buildWhatsAppLink } from "@/lib/format";
import { usePreferencias } from "@/lib/usar-preferencias";
import type { Plano } from "@/lib/planejador";
import { dadosFichaAssinada, nomeArquivoFicha } from "@/lib/ficha-assinada";
import { mensagemFichaPlanejamento } from "@/lib/triagem-link";

type Para = "paciente" | "cliente";

function baixar(arquivo: File) {
  const url = URL.createObjectURL(arquivo);
  const a = document.createElement("a");
  a.href = url;
  a.download = arquivo.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export default function EnviarFichaPlanejamento({
  plano,
  sessao,
  clienteId,
  whatsappPaciente,
}: {
  plano: Plano;
  sessao: number;
  clienteId: string | null;
  whatsappPaciente?: string | null;
}) {
  const prefs = usePreferencias();
  const [escolher, setEscolher] = useState(false);
  const [gerando, setGerando] = useState<Para | null>(null);
  const [pronto, setPronto] = useState<{ arquivo: File; texto: string; zap: string | null } | null>(null);

  async function compartilhar(arquivo: File, texto: string): Promise<"ok" | "toque" | "sem"> {
    const dados = { files: [arquivo], text: texto, title: arquivo.name };
    if (!navigator.share || !navigator.canShare?.(dados)) return "sem";
    try {
      await navigator.share(dados);
      return "ok";
    } catch (e) {
      const nome = (e as Error)?.name;
      if (nome === "AbortError") return "ok";
      if (nome === "NotAllowedError") return "toque";
      return "sem";
    }
  }

  function semCompartilhar(arquivo: File, texto: string, zap: string | null, para: Para) {
    baixar(arquivo);
    const link = buildWhatsAppLink(zap, texto);
    if (link) window.open(link, "_blank");
    avisar(link ? "PDF baixado. Na conversa, anexe o arquivo pelo clipe." : `PDF baixado. Mande o arquivo ${para === "paciente" ? "ao paciente" : "à cliente"} pelo WhatsApp.`);
  }

  async function gerar(para: Para) {
    setGerando(para);
    try {
      let zap: string | null = para === "paciente" ? whatsappPaciente ?? null : null;
      let nomeCliente: string | null = null;
      if (para === "cliente" && clienteId) {
        const { data } = await createClient().from("clients").select("name, display_name, whatsapp").eq("id", clienteId).maybeSingle();
        zap = (data as { whatsapp?: string | null } | null)?.whatsapp ?? null;
        nomeCliente = (data as { display_name?: string | null; name?: string } | null)?.display_name || (data as { name?: string } | null)?.name || null;
      }
      const texto = mensagemFichaPlanejamento(para, plano.paciente, sessao, plano.sessoesTotal, nomeCliente);
      const f = dadosFichaAssinada(plano, sessao, [], null);
      f.titulo = f.titulo.replace("Ficha do Paciente", "Ficha de Planejamento");
      const { gerarFichaAssinadaPdf } = await import("@/lib/ficha-assinada-pdf");
      const blob = await gerarFichaAssinadaPdf(f, `${window.location.origin}/harmonize-logo-full.png`, prefs.empresa.rodapeDocumentos.trim(), "Ficha de Planejamento");
      const arquivo = new File([blob], nomeArquivoFicha(plano.paciente, sessao).replace("Ficha HIPRO", "Planejamento HIPRO"), { type: "application/pdf" });
      const r = await compartilhar(arquivo, texto);
      if (r === "toque") setPronto({ arquivo, texto, zap });
      else {
        if (r === "sem") semCompartilhar(arquivo, texto, zap, para);
        setEscolher(false);
      }
    } catch (e) {
      avisar((e as Error).message || "Não consegui gerar a ficha. Confira a internet.", "erro");
    } finally {
      setGerando(null);
    }
  }

  async function enviarPronto() {
    if (!pronto) return;
    const r = await compartilhar(pronto.arquivo, pronto.texto);
    if (r === "sem") semCompartilhar(pronto.arquivo, pronto.texto, pronto.zap, "paciente");
    if (r !== "toque") {
      setPronto(null);
      setEscolher(false);
    }
  }

  if (pronto) {
    return (
      <button type="button" onClick={enviarPronto} className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-brand-teal px-4 text-xs font-bold text-white">
        <Send size={14} /> Ficha pronta: toque para enviar
      </button>
    );
  }
  if (!escolher) {
    return (
      <button type="button" onClick={() => setEscolher(true)} className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-neutral-700 ring-1 ring-neutral-200">
        <FileText size={14} /> Enviar ficha
      </button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-white p-2 ring-1 ring-neutral-200">
      <span className="px-1 text-xs font-semibold text-neutral-600">Enviar a ficha para:</span>
      {(["paciente", "cliente"] as Para[]).map((p) => (
        <button
          key={p}
          type="button"
          onClick={() => gerar(p)}
          disabled={!!gerando || (p === "cliente" && !clienteId)}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-brand-teal px-4 text-xs font-bold text-white disabled:opacity-50"
        >
          {gerando === p ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} {p === "paciente" ? "Paciente" : "Cliente (clínica)"}
        </button>
      ))}
      <button type="button" onClick={() => setEscolher(false)} aria-label="Cancelar" className="flex h-9 w-9 items-center justify-center rounded-full text-neutral-500">
        <X size={16} />
      </button>
    </div>
  );
}
