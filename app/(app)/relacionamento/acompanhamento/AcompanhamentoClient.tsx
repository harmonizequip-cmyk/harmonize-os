"use client";

// Acompanhar clientes novas: quem fez a primeira locação de HIPRO recebe
// mensagem 30, 60 e 90 dias depois. "WhatsApp" abre a conversa com o texto
// pronto e marca como enviada (anotação da cliente); "Pular" marca sem
// mandar; "Não é cliente nova" tira a pessoa do acompanhamento. Apagar a
// anotação na ficha devolve o lembrete.

import { useMemo, useState } from "react";
import Link from "next/link";
import { Check, MessageCircle, SkipForward, Sprout, UserX } from "lucide-react";
import HeroTela from "@/components/ui/HeroTela";
import { IconeChip } from "@/components/ui/Visual";
import MenuAtalhosCliente from "@/components/MenuAtalhosCliente";
import { avisar, confirmar } from "@/components/Dialogos";
import { useSomenteLeitura } from "@/components/SomenteLeitura";
import { createClient } from "@/lib/supabase/client";
import { buildWhatsAppLink } from "@/lib/format";
import { marcarConversaAberta } from "@/lib/registro-conversa";
import { usePreferencias } from "@/lib/usar-preferencias";
import { tratamentoEPrimeiroNome } from "@/lib/saudacao";
import {
  ANOTACAO_NAO_EH_NOVA,
  anotacaoAcompanhamento,
  mensagemAcompanhamento,
} from "@/lib/acompanhamento-novas";
import type { ItemAcompanhamento } from "@/lib/carregar-acompanhamento";

function dm(d: string) {
  return `${d.slice(8, 10)}/${d.slice(5, 7)}`;
}

function nomeCurto(c: ItemAcompanhamento["cliente"]) {
  const { tratamento, primeiroNome } = tratamentoEPrimeiroNome({ name: c.name, treatment: c.treatment, displayName: c.display_name });
  return primeiroNome ? `${tratamento ? `${tratamento} ` : ""}${primeiroNome}` : c.name;
}

function quando(atraso: number) {
  if (atraso === 0) return "completou hoje";
  if (atraso === 1) return "completou ontem";
  return `completou há ${atraso} dias`;
}

export default function AcompanhamentoClient({ itens, hoje, erro }: { itens: ItemAcompanhamento[]; hoje: string; erro: string | null }) {
  const somenteLeitura = useSomenteLeitura();
  const { mensagens } = usePreferencias();
  const [feitos, setFeitos] = useState<Set<string>>(new Set());
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [aberta, setAberta] = useState<string | null>(null);

  const visiveis = useMemo(() => itens.filter((i) => !feitos.has(i.clientId)), [itens, feitos]);

  function texto(i: ItemAcompanhamento) {
    return mensagemAcompanhamento(
      {
        marco: i.marco,
        dataMarco: i.dataMarco,
        primeiraInicio: i.primeiraInicio,
        hoje,
        name: i.cliente.name,
        treatment: i.cliente.treatment,
        displayName: i.cliente.display_name,
      },
      mensagens
    );
  }

  async function anotar(i: ItemAcompanhamento, t: string): Promise<boolean> {
    setOcupado(i.clientId);
    const { error } = await createClient().rpc("salvar_anotacao_cliente", { p_client_id: i.clientId, p_texto: t, p_origem: "digitada" });
    setOcupado(null);
    if (error) {
      avisar("Não consegui salvar. Tente de novo.", "erro");
      return false;
    }
    setFeitos((f) => new Set(f).add(i.clientId));
    return true;
  }

  async function whatsapp(i: ItemAcompanhamento) {
    const link = buildWhatsAppLink(i.cliente.whatsapp, texto(i));
    if (!link) {
      avisar("Sem WhatsApp no cadastro. Abra a ficha para completar.", "erro");
      return;
    }
    marcarConversaAberta({ clientId: i.clientId, nome: nomeCurto(i.cliente), origem: "relacionamento" });
    window.open(link, "_blank");
    if (await anotar(i, anotacaoAcompanhamento(i.marco, "enviada"))) avisar(`Mensagem de ${i.marco} dias marcada como enviada.`);
  }

  async function pular(i: ItemAcompanhamento) {
    if (await anotar(i, anotacaoAcompanhamento(i.marco, "pulada"))) avisar(`Mensagem de ${i.marco} dias pulada.`);
  }

  async function naoEhNova(i: ItemAcompanhamento) {
    const ok = await confirmar({
      titulo: `${nomeCurto(i.cliente)} não é cliente nova?`,
      texto: "Ela sai do acompanhamento de 30, 60 e 90 dias (já alugava antes do app, por exemplo). Para voltar, apague a anotação na ficha.",
      confirmar: "Tirar do acompanhamento",
    });
    if (ok && (await anotar(i, ANOTACAO_NAO_EH_NOVA))) avisar(`${nomeCurto(i.cliente)} saiu do acompanhamento.`);
  }

  return (
    <div className="space-y-4">
      <HeroTela
        etiqueta="Relacionamento"
        rotulo="Acompanhar clientes novas"
        valor={
          <>
            {visiveis.length} <span className="text-base font-semibold text-teal-100">{visiveis.length === 1 ? "mensagem" : "mensagens"} na vez</span>
          </>
        }
        apoio="30, 60 e 90 dias depois da primeira locação"
      />

      <p className="px-1 text-[12px] leading-snug text-slate-500">
        Só para quem fez a primeira locação de HIPRO. Cada mensagem fica aqui por até 20 dias depois de vencer. Os textos se mudam em Configurações &gt; Mensagens.
      </p>

      {erro ? (
        <div className="cartao p-4 text-sm text-rose-700">{erro}</div>
      ) : visiveis.length === 0 ? (
        <div className="flex flex-col items-center gap-2 cartao p-6 text-center">
          <Sprout className="text-brand-teal" />
          <p className="text-sm font-bold text-neutral-900">{feitos.size ? "Tudo em dia 🎉" : "Nenhuma cliente nova na vez hoje"}</p>
          <p className="text-xs text-neutral-500">Quando completar 30, 60 ou 90 dias da primeira locação de alguém, ela aparece aqui.</p>
        </div>
      ) : (
        <ul className="space-y-2.5">
          {visiveis.map((i) => (
            <li key={i.clientId} className="cartao p-4">
              <div className="flex items-start gap-3">
                <IconeChip icone={Sprout} cor="verde" tamanho="lg" />
                <div className="min-w-0 flex-1">
                  <Link href={`/clientes/${i.clientId}`} className="block truncate text-[15px] font-bold text-neutral-900">
                    {nomeCurto(i.cliente)}
                  </Link>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-bold text-emerald-700">{i.marco} dias</span>
                    {i.atraso > 7 && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-bold text-amber-700">atrasada</span>}
                    {i.locacoes > 1 && <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[10.5px] font-bold text-teal-700">já voltou a alugar</span>}
                  </div>
                  <p className="mt-1.5 text-[13px] leading-snug text-neutral-700">
                    Primeira locação em {dm(i.primeiraInicio)}
                    {i.primeiraFim !== i.primeiraInicio ? ` a ${dm(i.primeiraFim)}` : ""}: {quando(i.atraso)} ({dm(i.dataMarco)}).
                  </p>
                  {i.cliente.city && <p className="mt-0.5 text-[11.5px] text-neutral-400">{i.cliente.city}</p>}
                </div>
                <MenuAtalhosCliente
                  clienteId={i.clientId}
                  nome={i.cliente.name}
                  nomeCurto={i.cliente.display_name}
                  tratamento={i.cliente.treatment}
                  className="-mr-2 -mt-2 flex-shrink-0"
                />
              </div>

              <button
                type="button"
                onClick={() => setAberta(aberta === i.clientId ? null : i.clientId)}
                className="mt-2 text-[12px] font-semibold text-brand-teal"
              >
                {aberta === i.clientId ? "Esconder a mensagem" : "Ver a mensagem"}
              </button>
              {aberta === i.clientId && (
                <p className="mt-1.5 whitespace-pre-line rounded-xl bg-neutral-50 p-3 text-[12.5px] leading-snug text-neutral-700">{texto(i)}</p>
              )}

              {!somenteLeitura && (
                <div className="mt-3 grid grid-cols-[1fr_auto_auto] gap-2">
                  <button
                    type="button"
                    disabled={ocupado === i.clientId}
                    onClick={() => whatsapp(i)}
                    className="flex items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 py-2.5 text-sm font-bold text-white active:bg-emerald-700 disabled:opacity-60"
                  >
                    <MessageCircle size={16} /> WhatsApp
                  </button>
                  <button
                    type="button"
                    disabled={ocupado === i.clientId}
                    onClick={() => pular(i)}
                    className="flex items-center gap-1 rounded-2xl bg-neutral-100 px-3 text-xs font-bold text-neutral-700 active:bg-neutral-200"
                  >
                    <SkipForward size={15} /> Pular
                  </button>
                  <button
                    type="button"
                    disabled={ocupado === i.clientId}
                    onClick={() => naoEhNova(i)}
                    aria-label="Não é cliente nova"
                    title="Não é cliente nova"
                    className="flex items-center gap-1 rounded-2xl bg-neutral-100 px-3 text-xs font-bold text-neutral-500 active:bg-neutral-200"
                  >
                    <UserX size={15} /> Não é nova
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {feitos.size > 0 && (
        <p className="flex items-center justify-center gap-1 text-[12px] text-neutral-400">
          <Check size={13} /> {feitos.size} {feitos.size === 1 ? "resolvida" : "resolvidas"} agora
        </p>
      )}
    </div>
  );
}
