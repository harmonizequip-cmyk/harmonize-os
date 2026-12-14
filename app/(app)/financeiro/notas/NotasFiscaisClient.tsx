"use client";

// Tela Notas fiscais (14/12/2026): locações do mês com a situação da nota,
// resumo, abas e o aviso das pedidas há dias. Cada linha usa o mesmo
// NotaFiscalLocacao da ficha (pedir ao financeiro, registrar, anexar, mandar).

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ChevronLeft, ChevronRight, Download, Receipt } from "lucide-react";
import NotaFiscalLocacao from "@/components/NotaFiscalLocacao";
import { LinkCliente } from "@/components/Atalhos";
import { formatCurrency, formatDate } from "@/lib/format";
import { exportarTabela } from "@/lib/exportar-planilha";
import { useSomenteLeitura } from "@/components/SomenteLeitura";
import {
  diasDesdePedido,
  DIAS_PEDIDA_ATRASADA,
  filtrarPorAba,
  MSG_FALTA_SQL_NOTAS,
  notaDaLocacao,
  notasPorLocacao,
  ROTULO_SITUACAO,
  resumoNotas,
  situacaoDaNota,
  type AbaNotas,
  type LinhaNota,
  type NotaFiscal,
} from "@/lib/notas-fiscais";
import type { ClienteNota } from "@/lib/nota-fiscal";

export interface LocacaoLinha {
  id: string;
  client_id: string;
  event_date: string;
  event_date_end: string | null;
  shots: number;
  calculated_value: number;
  equipment_id: string | null;
}

export type ClienteLinha = ClienteNota & { id: string; display_name: string | null; treatment: string | null };

export type PedidaAntiga = NotaFiscal & {
  clients: { name: string; display_name: string | null } | null;
  rentals: { event_date: string } | null;
};

const ABAS: { id: AbaNotas; rotulo: string }[] = [
  { id: "sem_nota", rotulo: "Sem nota" },
  { id: "pedidas", rotulo: "Pedidas" },
  { id: "emitidas", rotulo: "Emitidas" },
  { id: "todas", rotulo: "Todas" },
];

function nomeMes(mes: string): string {
  const d = new Date(`${mes}-15T12:00:00Z`);
  return d.toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
}

function outroMes(mes: string, delta: number): string {
  const [a, m] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(a, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

export default function NotasFiscaisClient({
  mes,
  hoje,
  locacoes,
  notas,
  clientes,
  equipamentos,
  pedidas,
  faltaSql,
  erro,
  abaInicial,
}: {
  mes: string;
  hoje: string;
  locacoes: LocacaoLinha[];
  notas: NotaFiscal[];
  clientes: ClienteLinha[];
  equipamentos: { id: string; name: string }[];
  pedidas: PedidaAntiga[];
  faltaSql: boolean;
  erro: string | null;
  abaInicial?: string;
}) {
  const router = useRouter();
  const somenteLeitura = useSomenteLeitura();
  const [aba, setAba] = useState<AbaNotas>(ABAS.some((a) => a.id === abaInicial) ? (abaInicial as AbaNotas) : "sem_nota");
  const porCliente = useMemo(() => new Map(clientes.map((c) => [c.id, c])), [clientes]);
  const porEquip = useMemo(() => new Map(equipamentos.map((e) => [e.id, e.name])), [equipamentos]);
  const porLocacao = useMemo(() => notasPorLocacao(notas), [notas]);

  const linhas: LinhaNota[] = useMemo(
    () =>
      locacoes.map((l) => {
        const nota = notaDaLocacao(porLocacao.get(l.id) ?? []);
        const c = porCliente.get(l.client_id);
        return {
          rentalId: l.id,
          clientId: l.client_id,
          cliente: c?.name ?? "Cliente",
          data: l.event_date,
          dataFim: l.event_date_end,
          valor: Number(l.calculated_value) || 0,
          nota,
          situacao: situacaoDaNota(nota),
        };
      }),
    [locacoes, porLocacao, porCliente]
  );
  const resumo = resumoNotas(linhas);
  const visiveis = filtrarPorAba(linhas, aba);
  const atrasadas = pedidas.filter((p) => (diasDesdePedido(p, hoje) ?? 0) >= DIAS_PEDIDA_ATRASADA);
  const mesFuturo = mes > hoje.slice(0, 7);

  function exportar() {
    exportarTabela(
      linhas,
      [
        { titulo: "Data", valor: (l) => formatDate(l.data), tipo: "data" },
        { titulo: "Cliente", valor: (l) => l.cliente },
        { titulo: "Valor da locação", valor: (l) => l.valor, tipo: "moeda", total: true },
        { titulo: "Situação", valor: (l) => ROTULO_SITUACAO[l.situacao] },
        { titulo: "Número", valor: (l) => l.nota?.numero ?? "" },
        { titulo: "Emissão", valor: (l) => (l.nota?.data_emissao ? formatDate(l.nota.data_emissao) : ""), tipo: "data" },
        { titulo: "Valor da nota", valor: (l) => (l.nota?.status === "emitida" ? Number(l.nota.valor) : ""), tipo: "moeda", total: true },
        { titulo: "PDF anexado", valor: (l) => (l.nota?.arquivo_path ? "Sim" : "") },
        { titulo: "Observação", valor: (l) => l.nota?.observacao ?? "" },
      ],
      "notas-fiscais",
      nomeMes(mes),
      {
        titulo: "Notas fiscais",
        resumo: [
          { rotulo: "Locações", valor: resumo.locacoes, tipo: "inteiro" },
          { rotulo: "Sem nota", valor: resumo.semNota, tipo: "inteiro" },
          { rotulo: "Notas emitidas", valor: resumo.emitidas, tipo: "inteiro" },
          { rotulo: "Valor emitido", valor: resumo.valorEmitido, tipo: "moeda" },
        ],
      }
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-28">
      <div className="cartao p-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-sky-50 text-sky-700">
            <Receipt size={20} />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-lg font-bold text-neutral-900">Notas fiscais</h1>
            <p className="text-[12.5px] text-neutral-500">Quem já tem nota, quem falta e os arquivos guardados.</p>
          </div>
          {!faltaSql && linhas.length > 0 && (
            <button onClick={exportar} aria-label="Exportar planilha" className="rounded-xl border border-neutral-200 p-2 text-neutral-600">
              <Download size={17} />
            </button>
          )}
        </div>
        <div className="mt-3 flex items-center justify-between rounded-2xl bg-neutral-50 px-2 py-1.5">
          <Link href={`/financeiro/notas?mes=${outroMes(mes, -1)}`} aria-label="Mês anterior" className="rounded-lg p-2 text-neutral-600">
            <ChevronLeft size={18} />
          </Link>
          <span className="text-sm font-semibold capitalize text-neutral-800">{nomeMes(mes)}</span>
          <Link href={`/financeiro/notas?mes=${outroMes(mes, 1)}`} aria-label="Próximo mês" className="rounded-lg p-2 text-neutral-600">
            <ChevronRight size={18} />
          </Link>
        </div>
      </div>

      {faltaSql && <p className="cartao p-4 text-sm text-amber-800">{MSG_FALTA_SQL_NOTAS} Enquanto isso, o &quot;Pedir nota fiscal&quot; continua na ficha da cliente.</p>}
      {erro && <p className="cartao p-4 text-sm text-red-700">Erro ao carregar: {erro}</p>}

      {atrasadas.length > 0 && (
        <div className="cartao border-amber-200 p-4">
          <p className="flex items-center gap-2 text-sm font-semibold text-amber-800">
            <AlertTriangle size={16} /> {atrasadas.length === 1 ? "1 nota pedida" : `${atrasadas.length} notas pedidas`} há {DIAS_PEDIDA_ATRASADA} dias ou mais
          </p>
          <ul className="mt-2 space-y-1 text-[13px] text-neutral-700">
            {atrasadas.slice(0, 8).map((p) => (
              <li key={p.id} className="flex justify-between gap-2">
                <LinkCliente id={p.client_id}>{p.clients?.display_name || p.clients?.name || "Cliente"}</LinkCliente>
                <span className="text-neutral-500">
                  {p.rentals?.event_date ? `locação ${formatDate(p.rentals.event_date)} · ` : ""}pedida há {diasDesdePedido(p, hoje)} dias
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11.5px] text-neutral-500">Cobre o financeiro ou, se já chegou, abra a locação e registre a nota.</p>
        </div>
      )}

      {!faltaSql && !mesFuturo && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Numero rotulo="Locações" valor={String(resumo.locacoes)} sub={formatCurrency(resumo.valorLocacoes)} />
          <Numero rotulo="Sem nota" valor={String(resumo.semNota)} sub={formatCurrency(resumo.valorSemNota)} destaque={resumo.semNota > 0} />
          <Numero rotulo="Pedidas" valor={String(resumo.pedidas)} />
          <Numero rotulo="Emitidas" valor={String(resumo.emitidas)} sub={formatCurrency(resumo.valorEmitido)} />
        </div>
      )}

      {mesFuturo ? (
        <p className="cartao p-4 text-sm text-neutral-500">Mês que ainda não chegou: as locações aparecem aqui depois de acontecerem.</p>
      ) : (
        <>
          <div className="flex gap-1.5 overflow-x-auto">
            {ABAS.map((a) => {
              const n = filtrarPorAba(linhas, a.id).length;
              return (
                <button
                  key={a.id}
                  onClick={() => setAba(a.id)}
                  className={`whitespace-nowrap rounded-full border px-3 py-1.5 text-[13px] font-medium ${
                    aba === a.id ? "border-brand-teal bg-brand-teal/10 text-brand-teal-dark" : "border-neutral-200 bg-white text-neutral-600"
                  }`}
                >
                  {a.rotulo} · {n}
                </button>
              );
            })}
          </div>

          <div className="space-y-2">
            {visiveis.map((l) => {
              const loc = locacoes.find((x) => x.id === l.rentalId)!;
              const cliente = porCliente.get(l.clientId);
              return (
                <div key={l.rentalId} className="cartao p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <LinkCliente id={l.clientId} className="text-sm font-semibold text-neutral-900">
                        {cliente?.display_name || l.cliente}
                      </LinkCliente>
                      <p className="text-[12px] text-neutral-500">
                        {formatDate(l.data)}
                        {l.dataFim && l.dataFim !== l.data ? ` a ${formatDate(l.dataFim)}` : ""}
                        {loc.equipment_id && porEquip.get(loc.equipment_id) ? ` · ${porEquip.get(loc.equipment_id)}` : ""}
                        {` · ${Number(loc.shots || 0).toLocaleString("pt-BR")} disparos`}
                      </p>
                    </div>
                    <span className="whitespace-nowrap text-sm font-semibold text-neutral-800">{formatCurrency(l.valor)}</span>
                  </div>
                  {cliente && !somenteLeitura && (
                    <NotaFiscalLocacao
                      cliente={cliente}
                      locacao={{ ...loc, calculated_value: Number(loc.calculated_value) || 0, equipamento: loc.equipment_id ? porEquip.get(loc.equipment_id) ?? null : null }}
                      notas={porLocacao.get(l.rentalId) ?? []}
                      faltaSql={faltaSql}
                      onMudou={() => router.refresh()}
                    />
                  )}
                  {somenteLeitura && <p className="mt-1.5 text-[12px] text-neutral-500">{ROTULO_SITUACAO[l.situacao]}</p>}
                </div>
              );
            })}
            {visiveis.length === 0 && !erro && (
              <p className="cartao p-6 text-center text-sm text-neutral-400">
                {linhas.length === 0 ? "Nenhuma locação neste mês." : aba === "sem_nota" ? "Todas as locações do mês já têm nota ou pedido." : "Nada nesta aba."}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Numero({ rotulo, valor, sub, destaque }: { rotulo: string; valor: string; sub?: string; destaque?: boolean }) {
  return (
    <div className="cartao p-3">
      <p className="text-[11.5px] text-neutral-500">{rotulo}</p>
      <p className={`text-xl font-bold ${destaque ? "text-amber-700" : "text-neutral-900"}`}>{valor}</p>
      {sub && <p className="text-[11.5px] text-neutral-500">{sub}</p>}
    </div>
  );
}
