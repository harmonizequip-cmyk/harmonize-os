"use client";

import { useState } from "react";
import { canvasToPngFile } from "@/lib/availability-image";
import { drawCalculoImage, type DadosImagemCalculo } from "@/lib/calculo-image";
import { buildWhatsAppLink } from "@/lib/format";
import { renderizarModelo } from "@/lib/mensagens-modelos";
import { variaveisDaPessoa } from "@/lib/saudacao";
import { usePreferencias } from "@/lib/usar-preferencias";

/**
 * Botão "Gerar imagem do cálculo": desenha o cálculo dos disparos numa única
 * imagem (mesmo estilo da tela) e deixa compartilhar ou baixar. No celular
 * abre o compartilhamento nativo com a imagem anexada; onde não existe,
 * baixa a imagem e abre a conversa do cliente no WhatsApp para anexá-la (o
 * WhatsApp não aceita anexo por link).
 */
export default function CalculoImagemBotao({
  dados,
  whatsapp,
  classeBotao,
  rotulo,
}: {
  dados: DadosImagemCalculo | null;
  whatsapp?: string | null;
  classeBotao?: string;
  rotulo?: string;
}) {
  const [gerando, setGerando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [previa, setPrevia] = useState<string | null>(null);
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [nota, setNota] = useState<string | null>(null);
  // Texto de Configurações > Mensagens (modelo "Imagem do cálculo").
  const modelosMensagem = usePreferencias().mensagens;

  if (!dados) return null;

  const nomeArquivo = `calculo-${(dados.cliente ?? "cliente").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30)}-${dados.dataEvento ?? "hoje"}.png`;

  async function gerar() {
    if (!dados) return;
    setGerando(true);
    setErro(null);
    setNota(null);
    try {
      const canvas = await drawCalculoImage(dados);
      setArquivo(await canvasToPngFile(canvas, nomeArquivo));
      setPrevia(canvas.toDataURL("image/png"));
    } catch {
      setErro("Não consegui gerar a imagem. Tente de novo.");
    }
    setGerando(false);
  }

  function baixar() {
    if (!previa) return;
    const link = document.createElement("a");
    link.href = previa;
    link.download = nomeArquivo;
    link.click();
  }

  async function compartilhar() {
    if (!arquivo) return;
    const podeCompartilharArquivo =
      typeof navigator !== "undefined" && "canShare" in navigator && navigator.canShare({ files: [arquivo] });
    if (podeCompartilharArquivo) {
      try {
        await navigator.share({ files: [arquivo], title: dados?.modo === "extrato" ? "Conta em aberto" : "Cálculo dos disparos" });
        return;
      } catch {
        // Cancelou o compartilhamento nativo: cai no plano B.
      }
    }
    baixar();
    const texto = renderizarModelo("calculo", { nome: variaveisDaPessoa({ name: dados?.cliente }).nome }, modelosMensagem);
    const link = buildWhatsAppLink(whatsapp ?? null, texto);
    if (link) {
      window.open(link, "_blank");
      setNota("Baixei a imagem e abri a conversa no WhatsApp. Falta só anexar a imagem que acabou de baixar.");
    } else {
      setNota("Baixei a imagem. Envie pelo WhatsApp anexando o arquivo.");
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={gerar}
        disabled={gerando}
        className={
          classeBotao ??
          "w-full rounded-xl border border-brand-teal py-2 text-sm font-medium text-brand-teal disabled:opacity-60"
        }
      >
        {gerando ? "Gerando imagem..." : rotulo ?? "🖼️ Gerar imagem do cálculo"}
      </button>
      {erro && <p className="mt-1 text-xs text-red-600">{erro}</p>}

      {previa && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
          onClick={() => setPrevia(null)}
        >
          <div
            className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-4 shadow-2xl sm:rounded-3xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={previa} alt="Cálculo dos disparos" className="mx-auto w-full rounded-xl border border-neutral-200" />
            {nota && <p className="mt-2 text-xs text-neutral-500">{nota}</p>}
            <div className="mt-3 flex flex-col gap-2">
              <button
                type="button"
                onClick={compartilhar}
                className="rounded-xl bg-brand-teal py-2.5 text-sm font-medium text-white"
              >
                Compartilhar (WhatsApp)
              </button>
              <button
                type="button"
                onClick={baixar}
                className="rounded-xl border border-neutral-300 py-2.5 text-sm font-medium text-neutral-600"
              >
                Baixar imagem
              </button>
              <button type="button" onClick={() => setPrevia(null)} className="py-1.5 text-xs text-neutral-500 underline">
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
