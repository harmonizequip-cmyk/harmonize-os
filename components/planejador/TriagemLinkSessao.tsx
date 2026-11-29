"use client";

// Triagem e termo pelo link (pedido do dono, 29/11/2026), dentro de cada
// sessão: antes do procedimento, "Mandar triagem e termo ao paciente" cria o
// link (criar_link_triagem) e mostra "Abrir WhatsApp" e "Copiar link". Quando o
// paciente responde, mostra quem, quando e a situação, com "Imprimir" e
// "Apagar resposta". "Imprimir em branco" sai para assinar no papel.

import { useState } from "react";
import { ClipboardCheck, Copy, Loader2, MessageCircle, Printer, Send, Trash2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { avisar, confirmar } from "@/components/Dialogos";
import { buildWhatsAppLink } from "@/lib/format";
import { usePreferencias } from "@/lib/usar-preferencias";
import type { Plano } from "@/lib/planejador";
import { dataHoraCurta } from "@/lib/assinatura-sessao";
import { enderecoTriagem, mensagemLinkTriagem, type EstadoLink } from "@/lib/triagem-link";
import { htmlTriagemTermo, imprimir, imprimirDepois } from "@/lib/planejador-impressao";
import { imagemComoDataUrl, MSG_FALTA_SQL_TRIAGEM_LINK, PASTA_ASSINATURAS } from "@/lib/assinaturas-envio";

export default function TriagemLinkSessao({
  planoId,
  plano,
  sessao,
  estadoLink,
  semSql,
  whatsappPaciente,
  onMudou,
}: {
  planoId: string | null;
  plano: Plano;
  sessao: number;
  estadoLink: EstadoLink;
  semSql: boolean;
  whatsappPaciente?: string | null;
  onMudou: () => void;
}) {
  const prefs = usePreferencias();
  const [criando, setCriando] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const tokenAtual = token ?? (estadoLink.tipo === "aguardando" ? estadoLink.link.token : null);
  const origem = typeof window !== "undefined" ? window.location.origin : "";
  const link = tokenAtual ? enderecoTriagem(origem, tokenAtual) : null;
  const zap = link ? buildWhatsAppLink(whatsappPaciente, mensagemLinkTriagem(plano.paciente, link)) : null;

  async function criar() {
    if (semSql) return avisar(MSG_FALTA_SQL_TRIAGEM_LINK, "erro");
    if (!planoId) return avisar("Preencha o planejamento antes de mandar a triagem.", "erro");
    setCriando(true);
    const { data, error } = await createClient().rpc("criar_link_triagem", { p_planejamento_id: planoId, p_sessao: sessao });
    setCriando(false);
    if (error || !data) return avisar(error?.message || "Não consegui criar o link. Confira a internet.", "erro");
    setToken(String(data));
    onMudou();
  }

  async function copiar() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(mensagemLinkTriagem(plano.paciente, link));
      avisar("Mensagem com o link copiada. Cole na conversa do paciente.");
    } catch {
      avisar(link);
    }
  }

  function imprimirBranco() {
    if (!imprimir(htmlTriagemTermo(plano, sessao, origem, new Date(), prefs), `Triagem e termo - ${plano.paciente || "paciente"}`)) {
      avisar("O celular bloqueou a janela de impressão. Tente de novo.", "erro");
    }
  }

  function imprimirResposta() {
    if (estadoLink.tipo !== "respondido" || !estadoLink.registro) return;
    const { link: l, registro } = estadoLink;
    const ok = imprimirDepois(async () => {
      const src = await imagemComoDataUrl(createClient(), l.imagem);
      return htmlTriagemTermo(plano, sessao, origem, new Date(), prefs, { registro, nome: l.nome ?? plano.paciente, em: l.respondida_em ?? "", src });
    }, `Triagem e termo - ${l.nome ?? plano.paciente}`);
    if (!ok) avisar("O celular bloqueou a janela de impressão. Tente de novo.", "erro");
  }

  async function apagar() {
    if (estadoLink.tipo !== "respondido") return;
    const ok = await confirmar({
      titulo: "Apagar a triagem respondida?",
      texto: "A resposta e a assinatura do paciente pelo link são apagadas. Depois dá para mandar um link novo.",
      confirmar: "Apagar",
      perigo: true,
    });
    if (!ok) return;
    const sb = createClient();
    const { data, error } = await sb.rpc("excluir_link_triagem", { p_id: estadoLink.link.id });
    if (error) return avisar(error.message, "erro");
    if (data) await sb.storage.from(PASTA_ASSINATURAS).remove([String(data)]);
    setToken(null);
    onMudou();
  }

  const botao = "inline-flex min-h-10 items-center gap-1.5 rounded-full px-4 text-xs font-bold";

  return (
    <div className="mt-2 rounded-xl bg-white px-3 py-2.5 ring-1 ring-neutral-200">
      <p className="flex items-center gap-1.5 text-xs font-bold text-neutral-800">
        <ClipboardCheck size={14} className="text-brand-teal-dark" /> Triagem e termo antes do procedimento
      </p>

      {estadoLink.tipo === "respondido" ? (
        <>
          <p className={`mt-1 text-[11px] ${estadoLink.registro?.situacao === "absoluta" ? "font-bold text-rose-700" : estadoLink.registro?.situacao === "relativa" ? "text-amber-700" : "text-emerald-700"}`}>
            Assinada por {estadoLink.link.nome} pelo link em {dataHoraCurta(estadoLink.link.respondida_em ?? "")}.{" "}
            {estadoLink.registro?.situacao === "absoluta"
              ? `Marcou contraindicação absoluta: ${estadoLink.registro.nomes.join("; ")}.`
              : estadoLink.registro?.situacao === "relativa"
                ? `Marcou: ${estadoLink.registro.nomes.join("; ")}.`
                : "Sem contraindicações declaradas."}
          </p>
          <p className="mt-0.5 text-[11px] text-neutral-500">No &quot;Colher assinaturas&quot;, a triagem e o termo já vêm preenchidos.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" onClick={imprimirResposta} className={`${botao} bg-white text-neutral-700 ring-1 ring-neutral-200`}>
              <Printer size={14} /> Imprimir
            </button>
            <button type="button" onClick={apagar} className={`${botao} bg-white text-rose-700 ring-1 ring-rose-200`}>
              <Trash2 size={14} /> Apagar resposta
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-1 text-[11px] text-neutral-500">
            {link
              ? "Link pronto. O paciente responde e assina no celular dele; vale 7 dias."
              : estadoLink.tipo === "vencido"
                ? "O link mandado venceu sem resposta. Mande um novo."
                : "O paciente responde a triagem, lê o termo e assina pelo celular dele, antes do dia."}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {!link && (
              <button type="button" onClick={criar} disabled={criando} className={`${botao} bg-brand-teal text-white disabled:opacity-60`}>
                {criando ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Mandar triagem e termo ao paciente
              </button>
            )}
            {link && zap && (
              <a href={zap} target="_blank" rel="noopener noreferrer" className={`${botao} bg-emerald-600 text-white`}>
                <MessageCircle size={14} /> Abrir WhatsApp do paciente
              </a>
            )}
            {link && (
              <button type="button" onClick={copiar} className={`${botao} bg-white text-neutral-700 ring-1 ring-neutral-200`}>
                <Copy size={14} /> Copiar mensagem com o link
              </button>
            )}
            <button type="button" onClick={imprimirBranco} className={`${botao} bg-white text-neutral-700 ring-1 ring-neutral-200`}>
              <Printer size={14} /> Imprimir em branco
            </button>
          </div>
          {link && !whatsappPaciente && <p className="mt-1 text-[11px] text-amber-700">O paciente está sem WhatsApp na ficha: copie a mensagem e cole na conversa.</p>}
        </>
      )}
      {semSql && <p className="mt-1 text-[11px] text-amber-700">{MSG_FALTA_SQL_TRIAGEM_LINK}</p>}
    </div>
  );
}
