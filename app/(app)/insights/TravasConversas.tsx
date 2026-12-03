"use client";

// "Onde as conversas travam" (03/12/2026, pedido do dono): soma dos registros das
// perguntas depois da conversa dos últimos 90 dias (fora clientes de teste): o que
// mais trava, em que ponto as conversas param e como terminaram. Sem o SQL rodado
// ou sem registro, mostra só a explicação. Contas em lib/registro-conversa.ts.

import { useEffect, useState } from "react";
import { MessageCircle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { buscarTodas } from "@/lib/buscar-todas";
import { somarDias } from "@/lib/period";
import { resumoTravas, type ContagemTrava, type RegistroConversa, type ResumoTravas } from "@/lib/registro-conversa";

const DIAS = 90;

function Barras({ titulo, itens, total }: { titulo: string; itens: ContagemTrava[]; total: string }) {
  if (itens.length === 0) return null;
  return (
    <div className="mt-4">
      <p className="text-[12px] font-semibold uppercase tracking-wide text-neutral-500">{titulo}</p>
      <p className="text-[11.5px] text-neutral-400">{total}</p>
      <ul className="mt-2 space-y-1.5">
        {itens.slice(0, 6).map((i) => (
          <li key={i.id}>
            <div className="flex items-baseline justify-between gap-2 text-[13px]">
              <span className="text-neutral-800">{i.rotulo}</span>
              <span className="font-semibold text-neutral-900">
                {i.vezes} <span className="font-normal text-neutral-500">({Math.round(i.parte * 100)}%)</span>
              </span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-neutral-100">
              <div className="h-full rounded-full bg-[#1F9E97]" style={{ width: `${Math.max(4, Math.round(i.parte * 100))}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function TravasConversas({ hoje }: { hoje: string }) {
  const [resumo, setResumo] = useState<ResumoTravas | null>(null);
  const [semSql, setSemSql] = useState(false);
  const [erro, setErro] = useState(false);

  useEffect(() => {
    let vivo = true;
    const sb = createClient();
    const desde = `${somarDias(hoje, -DIAS)}T00:00:00-03:00`;
    buscarTodas<Pick<RegistroConversa, "resultado" | "objecoes" | "etapa">>((de, ate) =>
      sb
        .from("conversas_registro")
        .select("id, resultado, objecoes, etapa, clients!inner(is_test)")
        .eq("clients.is_test", false)
        .gte("created_at", desde)
        .order("id")
        .range(de, ate)
    )
      .then((l) => vivo && setResumo(resumoTravas(l)))
      .catch((e: Error) => {
        if (!vivo) return;
        if (/conversas_registro/.test(e.message)) setSemSql(true);
        else setErro(true);
      });
    return () => {
      vivo = false;
    };
  }, [hoje]);

  if (semSql) return null;

  return (
    <div className="cartao p-4">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-2xl bg-teal-50 text-teal-700">
          <MessageCircle size={19} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-neutral-900">Onde as conversas travam</p>
          <p className="text-xs text-neutral-500">Últimos {DIAS} dias, pelo que você respondeu depois de cada conversa</p>
        </div>
      </div>
      {erro && <p className="mt-3 text-xs text-rose-600">Não consegui carregar os registros de conversa.</p>}
      {resumo && resumo.conversas === 0 && (
        <p className="mt-3 text-[13px] text-neutral-600">
          Ainda sem registros. Depois de falar com alguém pelo WhatsApp do app, ao voltar ele pergunta como foi; as respostas aparecem aqui.
        </p>
      )}
      {resumo && resumo.conversas > 0 && (
        <>
          <p className="mt-3 text-[13px] text-neutral-700">
            {resumo.conversas} {resumo.conversas === 1 ? "conversa registrada" : "conversas registradas"}, {resumo.agendaram} com agendamento e {resumo.comTrava} com
            alguma trava.
          </p>
          <Barras titulo="O que mais trava" itens={resumo.objecoes} total={`Entre as ${resumo.comTrava} conversas com trava`} />
          <Barras titulo="Onde param" itens={resumo.etapas} total="Entre as conversas que não fecharam e têm o ponto marcado" />
          <Barras titulo="Como terminaram" itens={resumo.resultados} total={`Entre as ${resumo.conversas} conversas`} />
        </>
      )}
    </div>
  );
}
