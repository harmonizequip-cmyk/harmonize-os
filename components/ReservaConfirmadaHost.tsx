"use client";

// Imagem "RESERVA CONFIRMADA" para mandar à cliente. Fica no layout e escuta o
// evento disparado quando a taxa de reserva é paga ou isentada
// (TaxaRecebidaBotao) e pelo botão da janela do atendimento da Agenda. O
// botão some da tela assim que a taxa muda, por isso a oferta mora aqui.

import { useEffect, useState } from "react";
import { BadgeCheck, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { canvasToPngFile } from "@/lib/availability-image";
import { drawReservaConfirmadaImage } from "@/lib/reserva-confirmada-image";
import { dadosReservaConfirmada, ehReservaConfirmada, mensagemReservaConfirmada } from "@/lib/reserva-confirmada";
import { buildWhatsAppLink } from "@/lib/format";
import { saudacaoCurta, variaveisDaPessoa } from "@/lib/saudacao";
import { usePreferencias } from "@/lib/usar-preferencias";

export const EVENTO_RESERVA_CONFIRMADA = "harmonize:reserva-confirmada";

export interface ReservaConfirmadaPedido {
  eventoId: string;
  /** Veio da taxa recebida ou isentada: o título diz o que acabou de acontecer. */
  depoisDaTaxa?: "paga" | "isenta";
}

export function avisarReservaConfirmada(p: ReservaConfirmadaPedido) {
  window.dispatchEvent(new CustomEvent<ReservaConfirmadaPedido>(EVENTO_RESERVA_CONFIRMADA, { detail: p }));
}

function um<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

export default function ReservaConfirmadaHost() {
  const supabase = createClient();
  const preferencias = usePreferencias();
  const [pedido, setPedido] = useState<ReservaConfirmadaPedido | null>(null);
  const [gerando, setGerando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [previa, setPrevia] = useState<string | null>(null);
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [whats, setWhats] = useState<{ tel: string | null; texto: string } | null>(null);

  useEffect(() => {
    const ouvir = (e: Event) => {
      setPedido((e as CustomEvent<ReservaConfirmadaPedido>).detail);
      setPrevia(null);
      setArquivo(null);
      setWhats(null);
      setErro(null);
    };
    window.addEventListener(EVENTO_RESERVA_CONFIRMADA, ouvir);
    return () => window.removeEventListener(EVENTO_RESERVA_CONFIRMADA, ouvir);
  }, []);

  function fechar() {
    setPedido(null);
    setPrevia(null);
    setArquivo(null);
  }

  async function gerar() {
    if (!pedido) return;
    setGerando(true);
    setErro(null);
    try {
      const { data: ev, error } = await supabase
        .from("calendar_events")
        .select(
          "event_type, status, rental_id, confirmed, taxa_status, is_mentoria, date_start, date_end, time_start, time_end, local_atendimento, clients(name, treatment, display_name, whatsapp, city, state)"
        )
        .eq("id", pedido.eventoId)
        .single();
      if (error || !ev) throw new Error("Não consegui ler a reserva. Tente de novo.");
      if (!ehReservaConfirmada(ev as any)) {
        throw new Error("Esta reserva ainda não está confirmada: falta a taxa de reserva paga ou isenta.");
      }
      const c = um<any>((ev as any).clients);
      // Na imagem vai o tratamento e o primeiro nome ("Dra. Camila"), nunca o
      // nome do cadastro com marcas internas ("DRA. CAMILA - NATAL").
      const pessoa = variaveisDaPessoa({ name: c?.name, treatment: c?.treatment, displayName: c?.display_name });
      const dados = dadosReservaConfirmada({
        cliente: pessoa.nome || c?.name,
        dateStart: ev.date_start,
        dateEnd: ev.date_end,
        timeStart: ev.time_start,
        timeEnd: ev.time_end,
        localAtendimento: (ev as any).local_atendimento,
        cidade: c?.city,
        uf: c?.state,
        taxaStatus: ev.taxa_status,
      });
      const canvas = await drawReservaConfirmadaImage(dados, preferencias);
      setArquivo(await canvasToPngFile(canvas, `reserva-confirmada-${ev.date_start}.png`));
      setPrevia(canvas.toDataURL("image/png"));
      const saudacao = saudacaoCurta({ name: c?.name, treatment: c?.treatment, displayName: c?.display_name });
      setWhats({ tel: c?.whatsapp ?? null, texto: mensagemReservaConfirmada({ saudacao, dados }) });
    } catch (e) {
      setErro((e as Error)?.message || "Não consegui montar a imagem. Tente de novo.");
    }
    setGerando(false);
  }

  async function compartilhar() {
    if (!arquivo || !whats) return;
    const pode = "canShare" in navigator && navigator.canShare({ files: [arquivo] });
    if (pode) {
      try {
        // Sem await: esperar a cópia pode gastar o toque que o Compartilhar exige.
        navigator.clipboard?.writeText(whats.texto).catch(() => {});
        await navigator.share({ files: [arquivo], text: whats.texto });
        fechar();
        return;
      } catch (e) {
        if ((e as Error)?.name === "AbortError") return;
      }
    }
    // Sem Compartilhar com arquivo: baixa a imagem e abre a conversa.
    if (previa) {
      const a = document.createElement("a");
      a.href = previa;
      a.download = arquivo.name;
      a.click();
    }
    const link = buildWhatsAppLink(whats.tel, whats.texto);
    if (link) window.open(link, "_blank");
  }

  if (!pedido) return null;

  return (
    <div className="fixed inset-x-0 bottom-0 z-50 flex justify-center p-3 sm:bottom-4">
      <div className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-2xl border border-brand-teal/30 bg-white p-4 shadow-2xl">
        <div className="flex items-start justify-between gap-2">
          <p className="flex items-center gap-1.5 text-sm font-medium text-neutral-900">
            <BadgeCheck size={18} className="text-brand-teal" />
            {pedido.depoisDaTaxa === "paga"
              ? "Taxa registrada. A reserva está confirmada."
              : pedido.depoisDaTaxa === "isenta"
                ? "Taxa isentada. A reserva está confirmada."
                : "Reserva confirmada"}
          </p>
          <button onClick={fechar} aria-label="Fechar" className="text-neutral-400">
            <X size={18} />
          </button>
        </div>
        {!previa ? (
          <button
            type="button"
            onClick={gerar}
            disabled={gerando}
            className="mt-3 w-full rounded-xl bg-brand-teal py-2.5 text-sm font-medium text-white disabled:opacity-60"
          >
            {gerando ? "Montando a imagem..." : "Mandar \"Reserva confirmada\" para a cliente"}
          </button>
        ) : (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={previa} alt="Reserva confirmada" className="mx-auto mt-3 max-h-[50vh] rounded-xl border border-neutral-200" />
            <button
              type="button"
              onClick={compartilhar}
              className="mt-3 w-full rounded-xl bg-brand-teal py-2.5 text-sm font-medium text-white"
            >
              Compartilhar no WhatsApp
            </button>
            <p className="mt-1 text-center text-[11px] text-neutral-400">
              No WhatsApp, escolha a conversa da cliente. O texto também foi copiado.
            </p>
          </>
        )}
        {erro && <p className="mt-2 text-xs text-red-600">{erro}</p>}
      </div>
    </div>
  );
}
