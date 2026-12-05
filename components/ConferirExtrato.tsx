"use client";

// Conferir extrato da conta (04/12/2026, pedido do dono). O dono escolhe o OFX
// do extrato do Nubank; a tela compara com os lançamentos do app e mostra o que
// falta lançar, o que é parecido (ele confirma), o que só está no app e o que bate.
// Nada é lançado sem o toque dele. Regras em lib/conferir-extrato.ts.

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, FileUp, Loader2, PiggyBank, Undo2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { buscarTodas } from "@/lib/buscar-todas";
import { formatCurrency, formatDate } from "@/lib/format";
import { somarDias } from "@/lib/period";
import { ehAjusteDeSaldo } from "@/lib/ajuste-saldo";
import { salvarPreferencias } from "@/lib/settings";
import { esquecerPreferenciasDoNavegador } from "@/lib/usar-preferencias";
import { lerSaldoInformado } from "@/lib/ajuste-saldo";
import { rotuloFatura } from "@/lib/cartao";
import {
  agruparFaltas,
  categoriaSugerida,
  compararExtrato,
  contraparte,
  decodificarArquivo,
  descricaoSugerida,
  itensParaBanco,
  lerExtratoOfx,
  refDoPagamento,
  ROTULO_SUGESTAO,
  type Conferido,
  type ExtratoLido,
  type GrupoFalta,
  type LancApp,
  type LinhaConferencia,
} from "@/lib/conferir-extrato";
import type { DadosConferencia } from "@/lib/carregar-conferir-extrato";
import { avisar, confirmar, pedirTexto } from "@/components/Dialogos";
import { IconeChip } from "@/components/ui/Visual";
import { useSomenteLeitura } from "@/components/SomenteLeitura";

export const MSG_FALTA_SQL_CONFERIR = "Falta rodar o SQL do Conferir extrato.";

type Aba = "falta" | "parecido" | "soNoApp" | "bate" | "conferido";

const ROTULO_DECISAO: Record<Conferido["decisao"], string> = {
  lancado: "Lançado por aqui",
  ja_estava: "Já estava lançado",
  ignorado: "Ignorado",
};

function valorCor(v: number) {
  return v > 0 ? "text-emerald-700" : "text-rose-600";
}

function erroDoBanco(e: { message?: string } | null): string {
  const m = e?.message ?? "Não consegui salvar. Confira a internet e tente de novo.";
  if (/function .* does not exist|could not find the function|extrato_conferencias/i.test(m)) return MSG_FALTA_SQL_CONFERIR;
  return m;
}

export default function ConferirExtrato({ dados }: { dados: DadosConferencia }) {
  const router = useRouter();
  const somenteLeitura = useSomenteLeitura();
  const { escopo } = dados;
  const voltar = escopo === "pessoal" ? "/pessoal/lancamentos" : "/financeiro";

  const [extrato, setExtrato] = useState<ExtratoLido | null>(null);
  const [nomeArquivo, setNomeArquivo] = useState("");
  const [lancs, setLancs] = useState<LancApp[]>([]);
  const [conferidos, setConferidos] = useState<Conferido[]>([]);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [separados, setSeparados] = useState<Set<string>>(new Set());
  const [aba, setAba] = useState<Aba>("falta");
  const [ocupado, setOcupado] = useState<string | null>(null);

  async function carregarDoBanco(e: ExtratoLido) {
    const supabase = createClient();
    const ini = e.inicio ?? e.movs[0].data;
    const fim = e.fim ?? e.movs[e.movs.length - 1].data;
    const de = somarDias(ini, -5);
    const ate = somarDias(fim, 5);
    const origem = escopo === "harmonize" ? "transactions_contabilizaveis" : "transactions";
    const [tx, conf, pagtos] = await Promise.all([
      buscarTodas((a, b) => {
        let q = supabase
          .from(origem)
          .select("id, type, amount, date, description, payment_method, cartao_mov, categories(name)")
          .eq("scope", escopo)
          .gte("date", de)
          .lte("date", ate)
          .order("id")
          .range(a, b);
        if (escopo === "pessoal") q = q.eq("is_test", false);
        return q;
      }),
      dados.faltaSql
        ? Promise.resolve({ data: [], error: null })
        : supabase.from("extrato_conferencias").select("fitid, decisao, transaction_id").eq("scope", escopo).gte("data", somarDias(de, -30)).lte("data", ate),
      escopo === "harmonize"
        ? supabase.from("rental_payments").select("transaction_id, pix_conta").gte("data", de).lte("data", ate).not("transaction_id", "is", null)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (conf.error) throw new Error(conf.error.message);
    if (pagtos.error) throw new Error(pagtos.error.message);
    // Pix recebido em outra conta (não a padrão da Harmonize) nunca aparece neste extrato.
    const outraConta = new Set(
      ((pagtos.data ?? []) as { transaction_id: string; pix_conta: string | null }[])
        .filter((p) => p.pix_conta && p.pix_conta !== dados.contaPixPadrao)
        .map((p) => p.transaction_id),
    );
    const lista: LancApp[] = (tx as any[])
      .filter((t) => t.cartao_mov !== "compra" && t.payment_method !== "permuta" && t.payment_method !== "dinheiro")
      .filter((t) => !outraConta.has(t.id))
      .map((t) => {
        const cat = (Array.isArray(t.categories) ? t.categories[0]?.name : t.categories?.name) ?? null;
        return {
          id: t.id,
          data: t.date,
          valor: (t.type === "entrada" ? 1 : -1) * Number(t.amount),
          descricao: t.description ?? "",
          categoria: cat,
        };
      })
      .filter((l) => !ehAjusteDeSaldo(l.categoria));
    setLancs(lista);
    setConferidos((conf.data ?? []) as Conferido[]);
  }

  async function escolherArquivo(f: File | undefined) {
    if (!f) return;
    setErro(null);
    setCarregando(true);
    try {
      const e = lerExtratoOfx(decodificarArquivo(await f.arrayBuffer()));
      await carregarDoBanco(e);
      setExtrato(e);
      setNomeArquivo(f.name);
      setSeparados(new Set());
      setAba("falta");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não consegui ler o arquivo.");
    } finally {
      setCarregando(false);
    }
  }

  async function recarregar() {
    if (!extrato) return;
    try {
      await carregarDoBanco(extrato);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não consegui atualizar.");
    }
  }

  const resultado = useMemo(
    () => (extrato ? compararExtrato(extrato, lancs, conferidos, { escopo, nomeDono: dados.nomeDono, separados }) : null),
    [extrato, lancs, conferidos, escopo, dados.nomeDono, separados],
  );
  const grupos = useMemo(() => (resultado ? agruparFaltas(resultado.linhas) : []), [resultado]);

  async function rodar(chave: string, fn: () => Promise<string | null>, ok: string) {
    if (dados.faltaSql) {
      avisar(MSG_FALTA_SQL_CONFERIR, "erro");
      return;
    }
    setOcupado(chave);
    try {
      const falha = await fn();
      if (falha) avisar(falha, "erro");
      else {
        avisar(ok);
        await recarregar();
        router.refresh();
      }
    } finally {
      setOcupado(null);
    }
  }

  async function marcar(linhas: LinhaConferencia[], decisao: "ja_estava" | "ignorado", transactionId?: string) {
    const { error } = await createClient().rpc("conferir_extrato", {
      p_scope: escopo,
      p_itens: itensParaBanco(linhas),
      p_decisao: decisao,
      p_transaction_id: transactionId ?? null,
    });
    return error ? erroDoBanco(error) : null;
  }

  async function confirmarMesmo(ln: LinhaConferencia) {
    await rodar(
      ln.mov.fitid,
      async () => {
        const f1 = await marcar([ln], "ja_estava", ln.lancs[0].id);
        if (f1) return f1;
        // Dois lançamentos no app para um movimento: o segundo fica preso por uma linha "|2".
        if (ln.lancs[1]) return marcar([{ ...ln, mov: { ...ln.mov, fitid: `${ln.mov.fitid}|2` } }], "ja_estava", ln.lancs[1].id);
        return null;
      },
      "Marcado como o mesmo lançamento.",
    );
  }

  async function desfazer(ln: LinhaConferencia) {
    await rodar(
      ln.mov.fitid,
      async () => {
        const { error } = await createClient().rpc("desfazer_conferencia_extrato", {
          p_scope: escopo,
          p_fitids: [ln.mov.fitid, `${ln.mov.fitid}|2`],
        });
        return error ? erroDoBanco(error) : null;
      },
      ln.decisao === "lancado" ? "Conferência desfeita. O lançamento continua no app." : "Conferência desfeita.",
    );
  }

  async function informarCaixinha() {
    const txt = await pedirTexto({
      titulo: "Quanto tem hoje nas caixinhas?",
      texto: `Some o que está guardado nas caixinhas desta conta (${escopo === "pessoal" ? "pessoal" : "Harmonize"}). Daqui para frente o app soma o que você guardar e tirar.`,
      placeholder: "Ex.: 12.500,00",
      confirmar: "Salvar",
    });
    if (txt == null) return;
    const valor = lerSaldoInformado(txt);
    if (valor == null) {
      avisar("Não entendi o valor. Escreva como 12.500,00.", "erro");
      return;
    }
    const base = Math.round((valor - dados.caixinha.semBase) * 100) / 100;
    const atual = { baseHarmonize: 0, basePessoal: 0 };
    const supabase = createClient();
    const { data } = await supabase.from("settings").select("preferencias").eq("id", true).single();
    const cx = ((data as any)?.preferencias?.caixinhas ?? {}) as Partial<typeof atual>;
    const novo = { ...atual, ...cx, [escopo === "pessoal" ? "basePessoal" : "baseHarmonize"]: base };
    const { erro: e } = await salvarPreferencias(supabase, { caixinhas: novo });
    if (e) avisar(e, "erro");
    else {
      esquecerPreferenciasDoNavegador();
      avisar("Saldo das caixinhas guardado.");
      router.refresh();
    }
  }

  const abas: { id: Aba; rotulo: string; n: number }[] = resultado
    ? [
        { id: "falta", rotulo: "Faltam no app", n: resultado.contagem.falta },
        { id: "parecido", rotulo: "Parecidos", n: resultado.contagem.parecido },
        { id: "soNoApp", rotulo: "Só no app", n: resultado.soNoApp.length },
        { id: "bate", rotulo: "Batem", n: resultado.contagem.bate },
        { id: "conferido", rotulo: "Já conferidos", n: resultado.contagem.conferido },
      ]
    : [];

  return (
    <div className="space-y-4 pb-24">
      <div className="flex items-center gap-3">
        <Link href={voltar} className="rounded-xl border border-neutral-300 p-2 text-neutral-600" aria-label="Voltar">
          <ArrowLeft size={18} />
        </Link>
        <div>
          <h1 className="text-xl font-semibold text-neutral-900">Conferir extrato</h1>
          <p className="text-xs text-neutral-500">{escopo === "pessoal" ? "Conta pessoal" : "Conta da Harmonize"}</p>
        </div>
      </div>

      {dados.faltaSql && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {MSG_FALTA_SQL_CONFERIR} Dá para ver a comparação, mas nada pode ser gravado ainda.
        </div>
      )}
      {dados.erro && <div className="rounded-2xl border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">{dados.erro}</div>}

      <div className="cartao flex items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-3">
          <IconeChip icone={PiggyBank} cor="roxo" />
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">Caixinhas</p>
            <p className="text-lg font-extrabold tabular-nums text-neutral-900">{formatCurrency(dados.caixinha.saldo)}</p>
            <p className="text-[11px] text-neutral-400">
              {dados.caixinha.base !== 0 ? "O valor que você informou mais o que guardou e tirou depois." : "Só o que foi guardado e tirado pelo app. Informe quanto já tinha."}
            </p>
          </div>
        </div>
        {!somenteLeitura && (
          <button type="button" onClick={informarCaixinha} className="whitespace-nowrap rounded-xl border border-neutral-300 px-3 py-2 text-xs font-medium text-neutral-700">
            Informar saldo
          </button>
        )}
      </div>

      <label className="cartao flex cursor-pointer items-center gap-3 p-4">
        <IconeChip icone={carregando ? Loader2 : FileUp} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-neutral-900">{extrato ? "Escolher outro extrato" : "Escolher o extrato (OFX)"}</p>
          <p className="text-xs text-neutral-500">
            {extrato ? nomeArquivo : "No app do Nubank: Conta > Extrato > ícone de compartilhar > OFX. Um mês por vez."}
          </p>
        </div>
        <input type="file" accept=".ofx,application/x-ofx,text/plain" className="hidden" onChange={(e) => escolherArquivo(e.target.files?.[0])} disabled={carregando} />
      </label>
      {erro && <div className="rounded-2xl border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">{erro}</div>}

      {extrato && resultado && (
        <>
          <div className="cartao grid grid-cols-2 gap-3 p-4 text-sm">
            <div>
              <p className="text-[11px] uppercase text-neutral-500">Período</p>
              <p className="font-semibold text-neutral-900">
                {extrato.inicio ? formatDate(extrato.inicio) : "-"} a {extrato.fim ? formatDate(extrato.fim) : "-"}
              </p>
            </div>
            <div>
              <p className="text-[11px] uppercase text-neutral-500">Movimentos no banco</p>
              <p className="font-semibold text-neutral-900">{extrato.movs.length}</p>
            </div>
            {extrato.saldo != null && (
              <div>
                <p className="text-[11px] uppercase text-neutral-500">Saldo do banco no fim</p>
                <p className="font-semibold tabular-nums text-neutral-900">{formatCurrency(extrato.saldo)}</p>
              </div>
            )}
            <div>
              <p className="text-[11px] uppercase text-neutral-500">Saldo no app hoje</p>
              <p className="font-semibold tabular-nums text-neutral-900">{formatCurrency(dados.saldoApp)}</p>
            </div>
            <p className="col-span-2 text-[11px] text-neutral-400">
              Os dois saldos só batem se o extrato vai até hoje e tudo estiver lançado. Depois de conferir, use o Ajustar saldo para acertar a diferença que sobrar.
            </p>
          </div>

          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
            {abas.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => setAba(a.id)}
                className={`whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-semibold ${
                  aba === a.id ? "bg-neutral-900 text-white" : "border border-neutral-300 text-neutral-700"
                }`}
              >
                {a.rotulo} ({a.n})
              </button>
            ))}
          </div>

          {aba === "falta" &&
            (grupos.length === 0 ? (
              <Vazio texto="Nada faltando: todo movimento do banco já está no app ou foi decidido." />
            ) : (
              <div className="space-y-3">
                {grupos.map((g) => (
                  <CartaoFalta
                    key={g.chave}
                    grupo={g}
                    dados={dados}
                    ocupado={ocupado === g.chave}
                    somenteLeitura={somenteLeitura}
                    onLancar={(linhas, categoria, descricao, juntos) =>
                      rodar(
                        g.chave,
                        async () => {
                          const supabase = createClient();
                          const lotes = juntos ? [linhas] : linhas.map((l) => [l]);
                          for (const lote of lotes) {
                            const { error } = await supabase.rpc("lancar_do_extrato", {
                              p_scope: escopo,
                              p_itens: itensParaBanco(lote),
                              p_category_id: categoria,
                              p_descricao: linhas.length > 1 && !juntos ? descricaoSugerida(lote[0].mov) : descricao || descricaoSugerida(lote[0].mov),
                              p_forma: /compra no d[eé]bito/i.test(lote[0].mov.memo) ? "debito" : "pix",
                            });
                            if (error) return erroDoBanco(error);
                          }
                          return null;
                        },
                        lotes(linhas.length, juntos),
                      )
                    }
                    onFatura={(linhas, cartaoId, ref) =>
                      rodar(
                        g.chave,
                        async () => {
                          const supabase = createClient();
                          for (const l of linhas) {
                            const { data: id, error } = await supabase.rpc("pagar_fatura_cartao", {
                              p_cartao_id: cartaoId,
                              p_fatura_ref: ref,
                              p_valor: Math.abs(l.mov.valor),
                              p_data: l.mov.data,
                              p_forma: "pix",
                            });
                            if (error) return error.message;
                            const f = await marcar([l], "ja_estava", id as string);
                            if (f) return f;
                          }
                          return null;
                        },
                        "Pagamento de fatura registrado.",
                      )
                    }
                    onIgnorar={async (linhas) => {
                      if (!(await confirmar({ titulo: `Ignorar ${linhas.length === 1 ? "este movimento" : `estes ${linhas.length} movimentos`}?`, texto: "Ele não entra no app e não aparece de novo nesta conferência.", confirmar: "Ignorar" })))
                        return;
                      await rodar(g.chave, () => marcar(linhas, "ignorado"), "Ignorado.");
                    }}
                  />
                ))}
              </div>
            ))}

          {aba === "parecido" &&
            (resultado.contagem.parecido === 0 ? (
              <Vazio texto="Nenhum movimento parecido para confirmar." />
            ) : (
              <div className="space-y-3">
                {resultado.linhas
                  .filter((l) => l.situacao === "parecido")
                  .map((ln) => (
                    <div key={ln.mov.fitid} className="cartao space-y-2 p-4">
                      <LinhaBanco ln={ln} />
                      <div className="rounded-xl bg-neutral-50 p-2 text-xs text-neutral-600">
                        <p className="mb-1 font-semibold text-neutral-700">No app{ln.lancs.length > 1 ? " (somando os dois)" : ""}:</p>
                        {ln.lancs.map((l) => (
                          <LinhaApp key={l.id} l={l} escopo={escopo} />
                        ))}
                        {ln.lancs.length === 1 && (
                          <p className="mt-1 text-[11px] text-amber-700">Diferença de {formatCurrency(Math.abs(Math.abs(ln.mov.valor) - Math.abs(ln.lancs[0].valor)))}</p>
                        )}
                      </div>
                      {!somenteLeitura && (
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={ocupado === ln.mov.fitid}
                            onClick={() => confirmarMesmo(ln)}
                            className="flex-1 rounded-xl bg-neutral-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
                          >
                            É o mesmo
                          </button>
                          <button
                            type="button"
                            onClick={() => setSeparados((s) => new Set(s).add(ln.mov.fitid))}
                            className="flex-1 rounded-xl border border-neutral-300 px-3 py-2 text-xs font-semibold text-neutral-700"
                          >
                            Não é: lançar à parte
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
              </div>
            ))}

          {aba === "soNoApp" &&
            (resultado.soNoApp.length === 0 ? (
              <Vazio texto="Todo lançamento do período apareceu no banco." />
            ) : (
              <div className="cartao space-y-2 p-4">
                <p className="text-xs text-neutral-500">
                  Lançados no app neste período e que não apareceram no extrato. Pode ser dinheiro que entrou em outra conta, data ou valor diferente, lançamento repetido ou que não aconteceu. Toque para abrir.
                </p>
                {resultado.soNoApp.map((l) => (
                  <LinhaApp key={l.id} l={l} escopo={escopo} link />
                ))}
              </div>
            ))}

          {aba === "bate" &&
            (resultado.contagem.bate === 0 ? (
              <Vazio texto="Nenhum movimento bateu ainda." />
            ) : (
              <div className="cartao divide-y divide-neutral-100 p-2">
                {resultado.linhas
                  .filter((l) => l.situacao === "bate")
                  .map((ln) => (
                    <div key={ln.mov.fitid} className="flex items-start gap-2 p-2">
                      <Check size={16} className="mt-0.5 shrink-0 text-emerald-600" />
                      <div className="min-w-0 flex-1">
                        <LinhaBanco ln={ln} compacta />
                        <p className="truncate text-[11px] text-neutral-400">No app: {ln.lancs[0]?.descricao}</p>
                      </div>
                    </div>
                  ))}
              </div>
            ))}

          {aba === "conferido" &&
            (resultado.contagem.conferido === 0 ? (
              <Vazio texto="Nada conferido ainda neste extrato." />
            ) : (
              <div className="cartao divide-y divide-neutral-100 p-2">
                {resultado.linhas
                  .filter((l) => l.situacao === "conferido")
                  .map((ln) => (
                    <div key={ln.mov.fitid} className="flex items-start gap-2 p-2">
                      <div className="min-w-0 flex-1">
                        <LinhaBanco ln={ln} compacta />
                        <p className="text-[11px] text-neutral-500">
                          {ROTULO_DECISAO[ln.decisao!]}
                          {ln.lancs[0] ? `: ${ln.lancs[0].descricao}` : ""}
                        </p>
                      </div>
                      {!somenteLeitura && (
                        <button
                          type="button"
                          disabled={ocupado === ln.mov.fitid}
                          onClick={() => desfazer(ln)}
                          className="flex items-center gap-1 rounded-lg border border-neutral-300 px-2 py-1 text-[11px] text-neutral-600"
                        >
                          <Undo2 size={12} /> Desfazer
                        </button>
                      )}
                    </div>
                  ))}
              </div>
            ))}
        </>
      )}
    </div>
  );
}

function lotes(n: number, juntos: boolean) {
  if (juntos || n === 1) return "Lançado.";
  return `${n} lançamentos criados.`;
}

function Vazio({ texto }: { texto: string }) {
  return <div className="cartao p-4 text-sm text-neutral-500">{texto}</div>;
}

function LinhaBanco({ ln, compacta }: { ln: LinhaConferencia; compacta?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <p className={`truncate ${compacta ? "text-xs" : "text-sm"} font-medium text-neutral-900`}>{contraparte(ln.mov.memo)}</p>
        <p className="text-[11px] text-neutral-500">
          {formatDate(ln.mov.data)} · {ln.mov.memo.split(" - ")[0]}
        </p>
      </div>
      <p className={`whitespace-nowrap font-semibold tabular-nums ${compacta ? "text-xs" : "text-sm"} ${valorCor(ln.mov.valor)}`}>{formatCurrency(ln.mov.valor)}</p>
    </div>
  );
}

function LinhaApp({ l, escopo, link }: { l: LancApp; escopo: string; link?: boolean }) {
  const conteudo = (
    <div className="flex items-start justify-between gap-2 py-1">
      <div className="min-w-0">
        <p className="truncate text-xs font-medium text-neutral-800">{l.descricao || "Sem descrição"}</p>
        <p className="text-[11px] text-neutral-500">
          {formatDate(l.data)}
          {l.categoria ? ` · ${l.categoria}` : ""}
        </p>
      </div>
      <p className={`whitespace-nowrap text-xs font-semibold tabular-nums ${valorCor(l.valor)}`}>{formatCurrency(l.valor)}</p>
    </div>
  );
  if (!link) return conteudo;
  return (
    <Link href={`${escopo === "pessoal" ? "/pessoal/lancamentos" : "/financeiro"}?lancamento=${l.id}`} className="block rounded-lg px-1 hover:bg-neutral-50">
      {conteudo}
    </Link>
  );
}

function CartaoFalta({
  grupo,
  dados,
  ocupado,
  somenteLeitura,
  onLancar,
  onFatura,
  onIgnorar,
}: {
  grupo: GrupoFalta;
  dados: DadosConferencia;
  ocupado: boolean;
  somenteLeitura: boolean;
  onLancar: (linhas: LinhaConferencia[], categoria: string, descricao: string, juntos: boolean) => void;
  onFatura: (linhas: LinhaConferencia[], cartaoId: string, ref: string) => void;
  onIgnorar: (linhas: LinhaConferencia[]) => void;
}) {
  const primeiro = grupo.linhas[0].mov;
  const tipo = primeiro.valor > 0 ? "entrada" : "saida";
  const varios = grupo.linhas.length > 1;
  const [fora, setFora] = useState<Set<string>>(new Set());
  const [categoria, setCategoria] = useState(() => categoriaSugerida(primeiro, grupo.sugestao, dados.categorias));
  const [descricao, setDescricao] = useState(() =>
    grupo.sugestao === "laminas" ? "Lâminas vendidas (Pix)" : grupo.sugestao === "caixinha" ? (primeiro.valor < 0 ? "Guardado na caixinha" : "Tirado da caixinha") : descricaoSugerida(primeiro),
  );
  const [juntos, setJuntos] = useState(grupo.sugestao === "laminas");
  const [cartao, setCartao] = useState(dados.cartoes[0]?.id ?? "");
  const diaVenc = dados.cartoes.find((c) => c.id === cartao)?.dia_vencimento ?? 10;
  const [ref, setRef] = useState(() => refDoPagamento(primeiro.data, dados.cartoes[0]?.dia_vencimento ?? 10));
  const marcadas = grupo.linhas.filter((l) => !fora.has(l.mov.fitid));
  const total = marcadas.reduce((s, l) => s + l.mov.valor, 0);
  const opcoes = dados.categorias.filter((c) => c.type === tipo);
  const fatura = grupo.sugestao === "fatura";

  return (
    <div className="cartao space-y-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-neutral-900">{grupo.titulo}</p>
          <p className="text-[11px] text-neutral-500">
            {varios ? `${grupo.linhas.length} movimentos` : `${formatDate(primeiro.data)} · ${primeiro.memo.split(" - ")[0]}`}
            {grupo.sugestao !== "lancar" ? ` · sugestão: ${ROTULO_SUGESTAO[grupo.sugestao]}` : ""}
          </p>
        </div>
        <p className={`whitespace-nowrap text-sm font-bold tabular-nums ${valorCor(total || primeiro.valor)}`}>{formatCurrency(total)}</p>
      </div>

      {varios && (
        <div className="max-h-56 space-y-1 overflow-y-auto rounded-xl bg-neutral-50 p-2">
          {grupo.linhas.map((l) => (
            <label key={l.mov.fitid} className="flex items-center gap-2 text-xs text-neutral-700">
              <input
                type="checkbox"
                checked={!fora.has(l.mov.fitid)}
                onChange={(e) =>
                  setFora((s) => {
                    const n = new Set(s);
                    if (e.target.checked) n.delete(l.mov.fitid);
                    else n.add(l.mov.fitid);
                    return n;
                  })
                }
              />
              <span className="w-12 shrink-0 text-neutral-500">{formatDate(l.mov.data).slice(0, 5)}</span>
              <span className="min-w-0 flex-1 truncate">{contraparte(l.mov.memo)}</span>
              <span className="tabular-nums">{formatCurrency(l.mov.valor)}</span>
            </label>
          ))}
        </div>
      )}

      {!somenteLeitura && fatura && dados.cartoes.length > 0 && (
        <div className="grid grid-cols-2 gap-2">
          <select
            value={cartao}
            onChange={(e) => {
              setCartao(e.target.value);
              const d = dados.cartoes.find((c) => c.id === e.target.value)?.dia_vencimento ?? 10;
              setRef(refDoPagamento(primeiro.data, d));
            }}
            className="rounded-xl border border-neutral-300 px-2 py-2 text-xs"
          >
            {dados.cartoes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nome}
              </option>
            ))}
          </select>
          <input type="month" value={ref} onChange={(e) => setRef(e.target.value)} className="rounded-xl border border-neutral-300 px-2 py-2 text-xs" />
          <p className="col-span-2 text-[11px] text-neutral-500">
            Paga a fatura de {rotuloFatura(ref)} (vence dia {diaVenc}). Se você já importou a fatura com este pagamento, ele aparece em Batem.
          </p>
        </div>
      )}

      {!somenteLeitura && !fatura && (
        <div className="space-y-2">
          <select value={categoria} onChange={(e) => setCategoria(e.target.value)} className="w-full rounded-xl border border-neutral-300 px-2 py-2 text-xs">
            <option value="">Escolha a categoria ({tipo === "entrada" ? "entrada" : "saída"})</option>
            {opcoes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          {(!varios || juntos) && (
            <input
              value={descricao}
              onChange={(e) => setDescricao(e.target.value)}
              placeholder="Descrição"
              className="w-full rounded-xl border border-neutral-300 px-2 py-2 text-xs"
            />
          )}
          {varios && (
            <label className="flex items-center gap-2 text-xs text-neutral-700">
              <input type="checkbox" checked={juntos} onChange={(e) => setJuntos(e.target.checked)} />
              Lançar como um lançamento só
            </label>
          )}
          {grupo.sugestao === "retirada" && <p className="text-[11px] text-neutral-500">Retirada entra sozinha como entrada no Pessoal.</p>}
          {grupo.sugestao === "caixinha" && <p className="text-[11px] text-neutral-500">Caixinha mexe no saldo da conta e soma nas caixinhas; não entra no resultado.</p>}
        </div>
      )}

      {!somenteLeitura && (
        <div className="flex gap-2">
          {fatura ? (
            <button
              type="button"
              disabled={ocupado || !cartao || !/^\d{4}-\d{2}$/.test(ref) || marcadas.length === 0}
              onClick={() => onFatura(marcadas, cartao, ref)}
              className="flex-1 rounded-xl bg-neutral-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
            >
              {ocupado ? "Salvando..." : dados.cartoes.length ? "Registrar pagamento de fatura" : "Nenhum cartão cadastrado"}
            </button>
          ) : (
            <button
              type="button"
              disabled={ocupado || !categoria || marcadas.length === 0}
              onClick={() => onLancar(marcadas, categoria, descricao.trim(), juntos)}
              className="flex-1 rounded-xl bg-neutral-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
            >
              {ocupado ? "Salvando..." : varios && !juntos ? `Lançar os ${marcadas.length}` : "Lançar"}
            </button>
          )}
          <button
            type="button"
            disabled={ocupado || marcadas.length === 0}
            onClick={() => onIgnorar(marcadas)}
            className="rounded-xl border border-neutral-300 px-3 py-2 text-xs font-semibold text-neutral-700 disabled:opacity-50"
          >
            Ignorar
          </button>
        </div>
      )}
    </div>
  );
}
