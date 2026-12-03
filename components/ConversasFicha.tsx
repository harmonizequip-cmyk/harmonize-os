"use client";

// Cartão "Conversas" da ficha da cliente (03/12/2026, pedido do dono): os registros
// das perguntas depois da conversa (como ficou, o que travou, onde parou, próximo
// passo) e o botão "Registrar conversa" para registrar sem ter aberto o WhatsApp
// pelo app. Apagar tira o registro e a tarefa do próximo passo ainda aberta; a
// anotação fica. Sem o SQL rodado, o cartão não aparece.

import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { MessageCircle, Trash2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { abrirRegistroConversa, linhaDoRegistro, type RegistroConversa } from "@/lib/registro-conversa";
import { EVENTO_CONVERSA_REGISTRADA } from "@/components/RegistroConversaHost";
import { avisar, confirmar } from "@/components/Dialogos";
import { useSomenteLeitura } from "@/components/SomenteLeitura";

export default function ConversasFicha({ clienteId, nome }: { clienteId: string; nome: string }) {
  const somenteLeitura = useSomenteLeitura();
  const [linhas, setLinhas] = useState<RegistroConversa[] | null>(null);
  const [semSql, setSemSql] = useState(false);
  const [todas, setTodas] = useState(false);

  const carregar = useCallback(async () => {
    const { data, error } = await createClient()
      .from("conversas_registro")
      .select("id, client_id, resultado, objecoes, etapa, proximo_passo, observacao, origem, created_at")
      .eq("client_id", clienteId)
      .order("created_at", { ascending: false })
      .limit(30);
    if (error) {
      setSemSql(true);
      return;
    }
    setLinhas((data ?? []) as RegistroConversa[]);
  }, [clienteId]);

  useEffect(() => {
    carregar();
    function aoRegistrar(e: Event) {
      if ((e as CustomEvent<{ clientId: string }>).detail?.clientId === clienteId) carregar();
    }
    window.addEventListener(EVENTO_CONVERSA_REGISTRADA, aoRegistrar);
    return () => window.removeEventListener(EVENTO_CONVERSA_REGISTRADA, aoRegistrar);
  }, [carregar, clienteId]);

  if (semSql || !linhas) return null;
  if (somenteLeitura && linhas.length === 0) return null;

  async function apagar(r: RegistroConversa) {
    const ok = await confirmar({
      titulo: "Apagar este registro de conversa?",
      texto: "A tarefa do próximo passo, se ainda estiver aberta, vai junto. A anotação fica.",
      confirmar: "Apagar",
      perigo: true,
    });
    if (!ok) return;
    const { error } = await createClient().rpc("excluir_registro_conversa", { p_id: r.id });
    if (error) {
      avisar(error.message || "Não consegui apagar.", "erro");
      return;
    }
    carregar();
  }

  const visiveis = todas ? linhas : linhas.slice(0, 3);

  return (
    <div className="cartao p-4">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-2xl bg-teal-50 text-teal-700">
          <MessageCircle size={19} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-neutral-900">Conversas</p>
          <p className="text-xs text-neutral-500">
            {linhas.length === 0 ? "Nenhuma registrada ainda" : `${linhas.length}${linhas.length === 30 ? "+" : ""} registradas`}
          </p>
        </div>
        {!somenteLeitura && (
          <button
            type="button"
            onClick={() => abrirRegistroConversa({ clientId: clienteId, nome, origem: "ficha" })}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-teal-50 px-3 text-xs font-bold text-teal-700"
          >
            Registrar conversa
          </button>
        )}
      </div>
      {visiveis.length > 0 && (
        <ul className="mt-3 space-y-2">
          {visiveis.map((r) => (
            <li key={r.id} className="flex items-start gap-2 rounded-xl bg-neutral-50 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold text-neutral-500">
                  {format(new Date(r.created_at), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}
                </p>
                <p className="text-sm text-neutral-800">{linhaDoRegistro(r)}</p>
                {r.observacao && <p className="mt-0.5 line-clamp-2 text-[12.5px] text-neutral-500">{r.observacao}</p>}
              </div>
              {!somenteLeitura && (
                <button type="button" onClick={() => apagar(r)} aria-label="Apagar registro" className="rounded-lg p-1.5 text-neutral-400 hover:text-rose-600">
                  <Trash2 size={15} />
                </button>
              )}
            </li>
          ))}
          {linhas.length > 3 && !todas && (
            <li>
              <button type="button" onClick={() => setTodas(true)} className="text-xs font-semibold text-brand-teal-dark">
                Ver as {linhas.length} conversas
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
