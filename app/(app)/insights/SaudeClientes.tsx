"use client";

// Cérebro: saúde do consultório das clientes (03/12/2026). Sinais tirados do
// histórico de locações (lib/saude-clientes.ts), sem IA: quem está esfriando
// antes de sumir e quem está crescendo, com o que fazer e WhatsApp pronto.

import { useState } from "react";
import { Activity, ChevronDown, ChevronUp, HeartPulse, MessageCircle, TrendingDown, TrendingUp, Clock, Wallet, type LucideIcon } from "lucide-react";
import { buildWhatsAppLink } from "@/lib/format";
import { marcarConversaAberta } from "@/lib/registro-conversa";
import { saudacaoCurta } from "@/lib/saudacao";
import { mensagemSaude, type TipoSinal } from "@/lib/saude-clientes";
import type { SaudeComCliente } from "@/lib/carregar-saude-clientes";
import MenuAtalhosCliente from "@/components/MenuAtalhosCliente";
import { registrarConversa } from "@/lib/registrar-conversa";
import { createClient } from "@/lib/supabase/client";
import { avisar } from "@/components/Dialogos";

const VISUAL: Record<TipoSinal, { icone: LucideIcon; cor: string }> = {
  disparos_caindo: { icone: TrendingDown, cor: "bg-rose-50 text-rose-700 border-rose-200" },
  ritmo_lento: { icone: Clock, cor: "bg-amber-50 text-amber-700 border-amber-200" },
  pagamento_lento: { icone: Wallet, cor: "bg-violet-50 text-violet-700 border-violet-200" },
  crescendo: { icone: TrendingUp, cor: "bg-emerald-50 text-emerald-700 border-emerald-200" },
};

function nomeCurto(s: SaudeComCliente) {
  return [s.treatment, s.display_name || s.nome].filter(Boolean).join(" ");
}

export default function SaudeClientes({ lista, erro, hoje, somenteLeitura }: { lista: SaudeComCliente[]; erro: string | null; hoje: string; somenteLeitura: boolean }) {
  const supabase = createClient();
  const [aberto, setAberto] = useState(false);
  const [falados, setFalados] = useState<Set<string>>(new Set());
  const alertas = lista.filter((s) => s.gravidade > 0);
  const crescendo = lista.filter((s) => s.gravidade === 0);
  const visiveis = aberto ? lista : (alertas.length ? alertas : crescendo).slice(0, 3);

  async function whatsapp(s: SaudeComCliente) {
    const link = buildWhatsAppLink(s.whatsapp, mensagemSaude(saudacaoCurta({ name: s.nome, treatment: s.treatment, displayName: s.display_name }), s));
    if (!link) {
      avisar("Sem WhatsApp no cadastro. Abra a ficha para completar.", "erro");
      return;
    }
    if (!somenteLeitura) marcarConversaAberta({ clientId: s.client_id, nome: s.display_name || s.nome, origem: "saude" });
    window.open(link, "_blank");
    if (somenteLeitura) return;
    const falha = await registrarConversa(supabase, { clientId: s.client_id, ehCliente: true, titulo: "Conversa (Cérebro): saúde do consultório", hoje });
    if (falha) avisar(falha, "erro");
    else setFalados((f) => new Set(f).add(s.client_id));
  }

  return (
    <div className="rounded-2xl border bg-white p-4 shadow-sm">
      <div className="flex items-center gap-2">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
          <HeartPulse size={18} />
        </span>
        <div className="min-w-0">
          <p className="text-[15px] font-semibold text-neutral-900">Saúde do consultório</p>
          <p className="text-xs text-neutral-500">Quem está esfriando antes de sumir, e quem está crescendo.</p>
        </div>
      </div>

      {erro && <p className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{erro}</p>}
      {!erro && lista.length === 0 && (
        <p className="mt-3 flex items-center gap-2 text-sm text-neutral-500">
          <Activity size={15} /> Nenhum sinal agora. Todas no ritmo de sempre.
        </p>
      )}

      {!erro && lista.length > 0 && (
        <>
          <p className="mt-3 text-xs text-neutral-600">
            {alertas.length} {alertas.length === 1 ? "cliente com sinal de alerta" : "clientes com sinal de alerta"}
            {crescendo.length > 0 && ` · ${crescendo.length} ${crescendo.length === 1 ? "crescendo" : "crescendo"}`}
          </p>
          <div className="mt-2 space-y-2.5">
            {visiveis.map((s) => (
              <div key={s.client_id} className="rounded-xl border border-neutral-200 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-neutral-900">{nomeCurto(s)}</p>
                    <p className="text-[11px] text-neutral-500">
                      {s.locacoes} locações · última em {s.ultima.split("-").reverse().join("/")}
                      {s.city ? ` · ${s.city}` : ""}
                    </p>
                  </div>
                  <MenuAtalhosCliente clienteId={s.client_id} nome={s.nome} tratamento={s.treatment} whatsapp={s.whatsapp} />
                </div>
                <div className="mt-2 space-y-1.5">
                  {s.sinais.map((x) => {
                    const V = VISUAL[x.tipo];
                    const I = V.icone;
                    return (
                      <div key={x.tipo} className={`rounded-lg border px-2.5 py-1.5 ${V.cor}`}>
                        <p className="flex items-center gap-1.5 text-xs font-semibold">
                          <I size={13} /> {x.titulo}
                        </p>
                        <p className="mt-0.5 text-[11px] opacity-90">{x.detalhe}</p>
                      </div>
                    );
                  })}
                </div>
                {s.sugestao && <p className="mt-2 text-xs leading-relaxed text-neutral-700">{s.sugestao}</p>}
                <button
                  onClick={() => whatsapp(s)}
                  className={`mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-sm font-semibold ${falados.has(s.client_id) ? "border border-emerald-200 bg-emerald-50 text-emerald-700" : "bg-emerald-600 text-white"}`}
                >
                  <MessageCircle size={15} /> {falados.has(s.client_id) ? "Conversa registrada" : "Puxar conversa no WhatsApp"}
                </button>
              </div>
            ))}
          </div>
          {lista.length > visiveis.length || aberto ? (
            <button onClick={() => setAberto((v) => !v)} className="mt-2 flex w-full items-center justify-center gap-1 py-1.5 text-xs font-medium text-neutral-500">
              {aberto ? "Mostrar menos" : `Ver todas (${lista.length})`} {aberto ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
