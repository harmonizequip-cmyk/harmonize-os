"use client";

// Cérebro: ranking das clientes (10 melhores e 10 piores) e quem está há mais
// tempo sem alugar (pedido do dono, 07/12/2026). Nota e regras em
// lib/ranking-clientes.ts; WhatsApp pronto com o texto do Relacionamento e a
// pergunta "como foi a conversa?" no dia seguinte.

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp, MessageCircle, Trophy } from "lucide-react";
import { buildWhatsAppLink, formatCurrency } from "@/lib/format";
import { marcarConversaAberta } from "@/lib/registro-conversa";
import { saudacaoCurta } from "@/lib/saudacao";
import { mensagemRelacionamento } from "@/lib/relacionamento";
import { usePreferencias } from "@/lib/usar-preferencias";
import { melhores, piores, semAlugar, type OrdemSemAlugar } from "@/lib/ranking-clientes";
import type { ClienteRankingComDados } from "@/lib/carregar-ranking-clientes";
import MenuAtalhosCliente from "@/components/MenuAtalhosCliente";

type Aba = "melhores" | "piores" | "sem";

const ABAS: { id: Aba; rotulo: string }[] = [
  { id: "melhores", rotulo: "10 melhores" },
  { id: "piores", rotulo: "10 piores" },
  { id: "sem", rotulo: "Sem alugar" },
];

function nomeCurto(c: ClienteRankingComDados) {
  return [c.treatment, c.display_name || c.nome].filter(Boolean).join(" ");
}

function corDaNota(n: number) {
  if (n >= 70) return "bg-emerald-100 text-emerald-800";
  if (n >= 45) return "bg-amber-100 text-amber-800";
  return "bg-rose-100 text-rose-800";
}

export default function RankingClientes({ lista, erro, somenteLeitura }: { lista: ClienteRankingComDados[]; erro: string | null; somenteLeitura: boolean }) {
  const modelos = usePreferencias().mensagens;
  const [aba, setAba] = useState<Aba>("melhores");
  const [ordem, setOrdem] = useState<OrdemSemAlugar>("dias");
  const [verTodas, setVerTodas] = useState(false);
  const [explicar, setExplicar] = useState(false);

  const linhas =
    aba === "melhores" ? melhores(lista) : aba === "piores" ? piores(lista) : semAlugar(lista, ordem);
  const visiveis = aba === "sem" && !verTodas ? linhas.slice(0, 15) : linhas;

  function whatsapp(c: ClienteRankingComDados) {
    const texto = mensagemRelacionamento(
      { classe: c.diasSemAlugar > 120 ? "sumida" : c.passouDoRitmo && c.passouDoRitmo > 0 ? "em_risco" : "ativa", nome: c.nome, treatment: c.treatment, displayName: c.display_name },
      saudacaoCurta({ name: c.nome, treatment: c.treatment, displayName: c.display_name }),
      modelos
    );
    return buildWhatsAppLink(c.whatsapp, texto);
  }

  return (
    <div className="cartao rounded-2xl border bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-[15px] font-bold text-neutral-900">
          <Trophy size={18} className="text-amber-500" /> Ranking das clientes
        </p>
        <button onClick={() => setExplicar((v) => !v)} className="text-xs font-medium text-brand-teal-dark">
          {explicar ? "Fechar" : "Como a nota é feita"}
        </button>
      </div>
      {explicar && (
        <p className="mt-2 rounded-xl bg-neutral-50 p-3 text-xs leading-relaxed text-neutral-600">
          Nota de 0 a 100 dos últimos 12 meses: lucro (35), quantas vezes alugou (25), há quanto tempo alugou (15), como paga (15) e cancelamentos ou faltas (10).
          Os piores são as menores notas entre quem alugou nos últimos 18 meses; quem sumiu há mais tempo está em "Sem alugar".
        </p>
      )}
      {erro && <p className="mt-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{erro}</p>}

      <div className="mt-3 grid grid-cols-3 gap-1.5">
        {ABAS.map((a) => (
          <button
            key={a.id}
            onClick={() => setAba(a.id)}
            className={`rounded-xl border px-2 py-2 text-xs font-semibold ${aba === a.id ? "border-brand-teal bg-brand-teal text-white" : "border-neutral-200 bg-white text-neutral-600"}`}
          >
            {a.rotulo}
          </button>
        ))}
      </div>

      {aba === "sem" && (
        <div className="mt-2 flex gap-1.5">
          {(
            [
              ["dias", "Mais dias sem alugar"],
              ["ritmo", "Mais atrasadas no ritmo dela"],
            ] as const
          ).map(([id, r]) => (
            <button
              key={id}
              onClick={() => setOrdem(id)}
              className={`rounded-full border px-3 py-1 text-[11.5px] font-medium ${ordem === id ? "border-neutral-800 bg-neutral-800 text-white" : "border-neutral-200 text-neutral-600"}`}
            >
              {r}
            </button>
          ))}
        </div>
      )}

      {!erro && !linhas.length && <p className="mt-4 text-center text-sm text-neutral-500">Ninguém nesta lista.</p>}

      <ol className="mt-3 space-y-2">
        {visiveis.map((c, i) => {
          const link = somenteLeitura ? null : whatsapp(c);
          return (
            <li key={c.client_id} className="rounded-xl border border-neutral-200 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-neutral-900">
                    <span className="mr-1.5 text-neutral-400">{i + 1}.</span>
                    <Link href={`/clientes/${c.client_id}`} className="underline-offset-2 hover:underline">
                      {nomeCurto(c)}
                    </Link>
                  </p>
                  <p className="text-[11.5px] text-neutral-500">
                    {c.city ? `${c.city} · ` : ""}
                    {c.locacoesTotal} {c.locacoesTotal === 1 ? "locação" : "locações"} · {formatCurrency(c.faturadoTotal)} no total
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  {aba === "sem" ? (
                    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-bold ${c.diasSemAlugar > 120 ? "bg-rose-100 text-rose-800" : "bg-amber-100 text-amber-800"}`}>
                      {c.diasSemAlugar} dias
                    </span>
                  ) : (
                    <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${corDaNota(c.nota)}`}>{c.nota}</span>
                  )}
                  <MenuAtalhosCliente clienteId={c.client_id} nome={c.nome} tratamento={c.treatment} whatsapp={c.whatsapp} />
                </div>
              </div>
              {aba === "sem" ? (
                <p className="mt-1.5 text-xs text-neutral-600">
                  Última locação em {c.ultima.slice(8, 10)}/{c.ultima.slice(5, 7)}/{c.ultima.slice(0, 4)}
                  {c.ritmo ? ` · ritmo dela: a cada ${c.ritmo} dias` : " · alugou uma vez só"}
                  {c.passouDoRitmo && c.passouDoRitmo > 0 ? ` · ${c.passouDoRitmo} dias além do ritmo` : ""}
                </p>
              ) : (
                <ul className="mt-1.5 flex flex-wrap gap-1">
                  {c.motivos.map((m) => (
                    <li key={m.texto} className={`rounded-full px-2 py-0.5 text-[11px] ${m.bom ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>
                      {m.texto}
                    </li>
                  ))}
                </ul>
              )}
              {link && (aba !== "melhores" || c.diasSemAlugar > 30) && (
                <a
                  href={link}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => marcarConversaAberta({ clientId: c.client_id, nome: nomeCurto(c), origem: "cerebro" })}
                  className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white"
                >
                  <MessageCircle size={14} /> Chamar no WhatsApp
                </a>
              )}
            </li>
          );
        })}
      </ol>

      {aba === "sem" && linhas.length > 15 && (
        <button onClick={() => setVerTodas((v) => !v)} className="mt-2 flex w-full items-center justify-center gap-1 py-1.5 text-xs font-medium text-neutral-500">
          {verTodas ? "Mostrar menos" : `Ver todas (${linhas.length})`} {verTodas ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      )}
    </div>
  );
}
