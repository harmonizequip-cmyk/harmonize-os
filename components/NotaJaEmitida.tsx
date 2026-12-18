"use client";

// "Já emitida" (18/12/2026, pedido do dono): marca a nota fiscal da locação como
// emitida com um toque. Número e data são opcionais (sem número grava "s/n";
// data padrão hoje), o valor é o da nota pedida ou o da locação, e dá para
// anexar o PDF ou a foto da nota na hora (opcional). Se a nota foi pedida junto
// com outras locações ("uma nota só"), oferece marcar as outras também, com o
// mesmo número e o mesmo anexo. Corrigir depois: "Abrir nota".

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, Loader2, Paperclip, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { avisar } from "@/components/Dialogos";
import { formatCurrency } from "@/lib/format";
import { hojeLocal } from "@/lib/period";
import { periodoDaLocacao } from "@/lib/nota-fiscal";
import {
  caminhoAnexo,
  ehFaltaSqlNotas,
  ehNotaJunta,
  mimeDoAnexo,
  MSG_FALTA_SQL_NOTAS,
  numeroOuSem,
  TAMANHO_MAXIMO_ANEXO,
  tipoDoAnexo,
  type NotaFiscal,
} from "@/lib/notas-fiscais";

const PASTA = "notas-fiscais";

interface Irma {
  id: string;
  rental_id: string | null;
  valor: number | null;
  observacao: string | null;
  periodo: string;
}

export default function NotaJaEmitida({
  clienteId,
  rentalId,
  nota,
  valorLocacao,
  className,
  onMudou,
}: {
  clienteId: string;
  rentalId: string;
  /** Nota que já existe (pedida), ou null se ainda não há nota. */
  nota: NotaFiscal | null;
  valorLocacao: number;
  className: string;
  onMudou: () => void;
}) {
  const [aberta, setAberta] = useState(false);
  const [numero, setNumero] = useState("");
  const [data, setData] = useState(hojeLocal());
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [irmas, setIrmas] = useState<Irma[]>([]);
  const [juntas, setJuntas] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const hoje = hojeLocal();
  const valor = nota?.valor ?? (valorLocacao > 0 ? valorLocacao : null);

  // Nota pedida junto com outras: procura as outras ainda pedidas da mesma nota.
  useEffect(() => {
    if (!aberta || !nota || !ehNotaJunta(nota.observacao)) return;
    let vivo = true;
    createClient()
      .from("notas_fiscais")
      .select("id, rental_id, valor, observacao, rentals(event_date, event_date_end, shots, calculated_value)")
      .eq("client_id", clienteId)
      .eq("status", "pedida")
      .eq("observacao", nota.observacao as string)
      .neq("id", nota.id)
      .then(({ data: linhas }) => {
        if (!vivo || !linhas) return;
        setIrmas(
          linhas.map((l) => {
            const r = (Array.isArray(l.rentals) ? l.rentals[0] : l.rentals) as
              | { event_date: string; event_date_end: string | null; shots: number; calculated_value: number }
              | null;
            return {
              id: l.id as string,
              rental_id: l.rental_id as string | null,
              valor: (l.valor as number | null) ?? (r && r.calculated_value > 0 ? Number(r.calculated_value) : null),
              observacao: l.observacao as string | null,
              periodo: r ? periodoDaLocacao({ event_date: r.event_date, event_date_end: r.event_date_end, shots: r.shots, calculated_value: r.calculated_value }) : "outra locação",
            };
          })
        );
      });
    return () => {
      vivo = false;
    };
  }, [aberta, nota, clienteId]);

  function escolher(f: File | null) {
    setErro(null);
    if (!f) return setArquivo(null);
    if (tipoDoAnexo(f.name, f.type) !== "arquivo") return setErro("Escolha o PDF ou a foto da nota.");
    if (f.size > TAMANHO_MAXIMO_ANEXO) return setErro("Arquivo maior que 10 MB.");
    setArquivo(f);
  }

  async function salvar() {
    setErro(null);
    if (!valor) return setErro("A locação está sem valor. Use \"Registrar nota\" e informe o valor.");
    if (!data || data > hoje) return setErro("A data de emissão não pode ser depois de hoje.");
    setSalvando(true);
    const supabase = createClient();
    const alvos: { id: string | null; rental: string; valor: number; observacao: string | null }[] = [
      { id: nota?.id ?? null, rental: rentalId, valor, observacao: nota?.observacao ?? null },
      ...(juntas ? irmas.filter((i) => i.rental_id && i.valor).map((i) => ({ id: i.id, rental: i.rental_id as string, valor: i.valor as number, observacao: i.observacao })) : []),
    ];
    let falhouAnexo = false;
    for (const a of alvos) {
      const { data: id, error } = await supabase.rpc("salvar_nota_fiscal", {
        p_id: a.id,
        p_client_id: clienteId,
        p_rental_id: a.rental,
        p_status: "emitida",
        p_valor: a.valor,
        p_numero: numeroOuSem(numero),
        p_data_emissao: data,
        p_observacao: a.observacao,
      });
      if (error) {
        setSalvando(false);
        setErro(ehFaltaSqlNotas(error) || /salvar_nota_fiscal/.test(error.message) ? MSG_FALTA_SQL_NOTAS : error.message);
        onMudou();
        return;
      }
      if (arquivo) {
        const caminho = caminhoAnexo(id as string, "arquivo", arquivo.name);
        const { error: erroUp } = await supabase.storage
          .from(PASTA)
          .upload(caminho, arquivo, { contentType: mimeDoAnexo(arquivo.name, arquivo.type), upsert: false });
        if (erroUp) {
          falhouAnexo = true;
          continue;
        }
        const { data: antigo, error: erroAnexo } = await supabase.rpc("anexar_nota_fiscal", {
          p_id: id,
          p_tipo: "arquivo",
          p_path: caminho,
          p_nome: arquivo.name,
        });
        if (erroAnexo) {
          falhouAnexo = true;
          await supabase.storage.from(PASTA).remove([caminho]);
        } else if (antigo) await supabase.storage.from(PASTA).remove([antigo as string]);
      }
    }
    setSalvando(false);
    onMudou();
    setAberta(false);
    avisar(
      falhouAnexo
        ? "Nota marcada como emitida, mas o arquivo não subiu. Anexe pelo \"Abrir nota\"."
        : alvos.length > 1
          ? `${alvos.length} locações marcadas como nota emitida.`
          : "Nota marcada como emitida."
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setErro(null);
          setArquivo(null);
          setNumero("");
          setData(hojeLocal());
          setAberta(true);
        }}
        className={className}
      >
        <CheckCircle2 size={13} strokeWidth={1.75} /> Já emitida
      </button>
      {aberta &&
        createPortal(
          <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 sm:items-center" onClick={() => !salvando && setAberta(false)}>
            <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <p className="flex items-center gap-2 text-base font-bold text-neutral-900">
                  <CheckCircle2 size={18} className="text-emerald-600" /> Nota já emitida
                </p>
                <button onClick={() => setAberta(false)} aria-label="Fechar" className="rounded-full p-1.5 text-neutral-500 hover:bg-neutral-100">
                  <X size={18} />
                </button>
              </div>
              <p className="mt-1 text-[12.5px] text-neutral-500">
                Valor da nota: {valor ? formatCurrency(valor) : "sem valor"}. Número, data e anexo são opcionais.
              </p>

              <label className="mt-4 block text-xs font-medium text-neutral-600">Número da nota (opcional)</label>
              <input
                value={numero}
                onChange={(e) => setNumero(e.target.value)}
                inputMode="numeric"
                placeholder="Se não tiver à mão, deixe vazio"
                className="mt-1 w-full rounded-xl border border-neutral-200 px-3 py-2.5 text-sm"
              />

              <label className="mt-3 block text-xs font-medium text-neutral-600">Data de emissão</label>
              <input
                type="date"
                value={data}
                max={hoje}
                onChange={(e) => setData(e.target.value)}
                className="mt-1 w-full rounded-xl border border-neutral-200 px-3 py-2.5 text-sm"
              />

              <p className="mt-3 text-xs font-medium text-neutral-600">Anexar a nota (opcional)</p>
              <input
                ref={input}
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp,.pdf"
                className="hidden"
                onChange={(e) => {
                  escolher(e.target.files?.[0] ?? null);
                  e.target.value = "";
                }}
              />
              {arquivo ? (
                <div className="mt-1 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800">
                  <Paperclip size={15} className="flex-shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{arquivo.name}</span>
                  <button onClick={() => setArquivo(null)} className="text-xs font-semibold underline">
                    Tirar
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => input.current?.click()}
                  className="mt-1 flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-neutral-300 px-3 py-2.5 text-sm text-neutral-600"
                >
                  <Paperclip size={15} /> Escolher PDF ou foto da nota
                </button>
              )}

              {irmas.length > 0 && (
                <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl bg-neutral-50 p-3 text-[13px] text-neutral-700">
                  <input type="checkbox" checked={juntas} onChange={(e) => setJuntas(e.target.checked)} className="mt-0.5 h-5 w-5 accent-[#1F9E97]" />
                  <span>
                    Esta nota foi pedida junto com {irmas.length === 1 ? "outra locação" : `outras ${irmas.length} locações`} ({irmas.map((i) => i.periodo).join(", ")}). Marcar
                    {irmas.length === 1 ? " ela" : " todas"} como emitida também, com o mesmo número{arquivo ? " e o mesmo anexo" : ""}.
                  </span>
                </label>
              )}

              {erro && <p className="mt-3 text-[12.5px] text-red-600">{erro}</p>}

              <button
                onClick={salvar}
                disabled={salvando}
                className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 text-sm font-semibold text-white disabled:opacity-50"
              >
                {salvando ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
                {salvando ? "Salvando..." : "Marcar como emitida"}
              </button>
              <p className="mt-2 text-[11.5px] text-neutral-500">Para trocar o número, o valor ou o anexo depois, use &quot;Abrir nota&quot;.</p>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
