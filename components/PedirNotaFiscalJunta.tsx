"use client";

// Nota de várias locações juntas (17/12/2026, pedido do dono): quando a cliente
// tem duas ou mais locações já feitas sem nota, a ficha mostra este cartão. O dono
// marca as que entram, vê a soma e manda UM pedido ao financeiro (WhatsApp de
// Configurações > Empresa). Mandar registra cada locação marcada como "pedida"
// (com a observação da nota única). Texto em lib/nota-fiscal.ts.

import { useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Check, Copy, Receipt, Send, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { buildWhatsAppLink, formatCurrency } from "@/lib/format";
import { usePreferencias } from "@/lib/usar-preferencias";
import {
  faltandoParaNota,
  marcadasDeInicio,
  mensagemNotaFiscalJunta,
  periodoDaLocacao,
  somaDasLocacoes,
  type ClienteNota,
  type LocacaoNotaJunta,
} from "@/lib/nota-fiscal";

export default function PedirNotaFiscalJunta({
  clienteId,
  cliente,
  locacoes,
  faltaSql,
  onMudou,
}: {
  clienteId: string;
  cliente: ClienteNota;
  /** Locações já feitas, não canceladas e sem nota. */
  locacoes: LocacaoNotaJunta[];
  faltaSql: boolean;
  onMudou: () => void;
}) {
  const prefs = usePreferencias();
  const [aberto, setAberto] = useState(false);
  const [marcadas, setMarcadas] = useState<string[]>(() => marcadasDeInicio(locacoes));
  const [copiado, setCopiado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  if (locacoes.length < 2) return null;

  const escolhidas = locacoes.filter((l) => marcadas.includes(l.id));
  const texto = escolhidas.length ? mensagemNotaFiscalJunta(cliente, escolhidas) : "";
  const total = somaDasLocacoes(escolhidas);
  const falta = faltandoParaNota(cliente);
  const numero = prefs.empresa.whatsappFinanceiro;

  function alternar(id: string) {
    setMarcadas((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));
  }

  async function registrar() {
    if (faltaSql) return;
    const supabase = createClient();
    const datas = escolhidas.map((l) => periodoDaLocacao(l)).join(", ");
    for (const l of escolhidas) {
      const { error } = await supabase.rpc("salvar_nota_fiscal", {
        p_id: null,
        p_client_id: clienteId,
        p_rental_id: l.id,
        p_status: "pedida",
        p_valor: l.calculated_value > 0 ? l.calculated_value : null,
        p_observacao: `Pedida numa nota só junto com as locações de ${datas} (total ${formatCurrency(total)}).`,
      });
      if (error) {
        setErro("O pedido foi aberto no WhatsApp, mas não consegui marcar as notas como pedidas. Marque na locação.");
        break;
      }
    }
    onMudou();
  }

  function enviar() {
    if (!escolhidas.length) return;
    const link = numero ? buildWhatsAppLink(numero, texto) : `https://wa.me/?text=${encodeURIComponent(texto)}`;
    if (link) window.open(link, "_blank");
    void registrar().then(() => setAberto(false));
  }

  async function copiar() {
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2500);
    } catch {
      // sem área de transferência
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setErro(null);
          setAberto(true);
        }}
        className="cartao flex w-full items-center gap-3 p-3 text-left"
      >
        <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
          <Receipt size={18} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-neutral-900">Pedir uma nota só para várias locações</span>
          <span className="block text-xs text-neutral-500">{locacoes.length} locações sem nota fiscal · escolha e some</span>
        </span>
      </button>
      {aberto &&
        createPortal(
          <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setAberto(false)}>
            <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <p className="flex items-center gap-2 text-base font-bold text-neutral-900">
                  <Receipt size={18} className="text-brand-teal-dark" /> Uma nota para várias locações
                </p>
                <button onClick={() => setAberto(false)} aria-label="Fechar" className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100">
                  <X size={18} />
                </button>
              </div>
              <p className="mt-1 text-[12.5px] text-neutral-500">Marque as locações que entram na mesma nota.</p>
              <ul className="mt-3 space-y-1.5">
                {[...locacoes]
                  .sort((a, b) => b.event_date.localeCompare(a.event_date))
                  .map((l) => {
                    const on = marcadas.includes(l.id);
                    return (
                      <li key={l.id}>
                        <label className={`flex cursor-pointer items-center gap-3 rounded-2xl border p-3 ${on ? "border-brand-teal bg-brand-teal/5" : "border-neutral-200"}`}>
                          <input type="checkbox" checked={on} onChange={() => alternar(l.id)} className="h-5 w-5 accent-[#1F9E97]" />
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium text-neutral-900">
                              {periodoDaLocacao(l)}
                              {l.equipamento ? ` · ${l.equipamento}` : ""}
                            </span>
                            <span className="block text-xs text-neutral-500">{Number(l.shots).toLocaleString("pt-BR")} disparos</span>
                          </span>
                          <span className="text-sm font-semibold text-brand-teal">{formatCurrency(Number(l.calculated_value))}</span>
                        </label>
                      </li>
                    );
                  })}
              </ul>
              <div className="mt-3 flex items-center justify-between rounded-2xl bg-neutral-50 px-3 py-2.5">
                <span className="text-sm text-neutral-600">
                  {escolhidas.length} {escolhidas.length === 1 ? "locação" : "locações"}
                </span>
                <span className="text-base font-bold text-neutral-900">Total {formatCurrency(total)}</span>
              </div>
              {falta.length > 0 && (
                <p className="mt-3 flex items-start gap-1.5 rounded-2xl bg-amber-50 p-3 text-[12.5px] text-amber-800">
                  <AlertTriangle size={15} className="mt-0.5 flex-shrink-0" />
                  Falta no cadastro: {falta.join(", ")}. Complete em &quot;Editar&quot; na ficha antes de mandar, ou mande assim e o financeiro pede.
                </p>
              )}
              {texto && <pre className="mt-3 whitespace-pre-wrap rounded-2xl bg-neutral-50 p-3 font-sans text-[13px] leading-relaxed text-neutral-800">{texto}</pre>}
              {erro && <p className="mt-2 text-[12.5px] text-red-600">{erro}</p>}
              <div className="mt-3 flex gap-2">
                <button
                  onClick={enviar}
                  disabled={!escolhidas.length}
                  className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 text-sm font-semibold text-white disabled:opacity-40"
                >
                  <Send size={16} /> {numero ? "Mandar ao financeiro" : "Escolher contato no WhatsApp"}
                </button>
                <button
                  onClick={copiar}
                  disabled={!escolhidas.length}
                  className="flex min-h-12 items-center justify-center gap-1.5 rounded-2xl border border-neutral-200 px-4 text-sm text-neutral-700 disabled:opacity-40"
                >
                  {copiado ? <Check size={16} className="text-emerald-600" /> : <Copy size={16} />} {copiado ? "Copiado" : "Copiar"}
                </button>
              </div>
              <p className="mt-2 text-[11.5px] text-neutral-500">
                Ao mandar, cada locação marcada fica como &quot;NF pedida&quot;. Quando a nota sair, registre o mesmo número em cada uma.
              </p>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
