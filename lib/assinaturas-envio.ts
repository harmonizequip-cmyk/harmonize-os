// Assinaturas da sessão no navegador: carregar, enviar a imagem para a pasta
// privada "assinaturas", registrar no banco, apagar e baixar a imagem para a
// impressão. Só o dono (pode_assinar_sessao); as regras puras ficam em
// lib/assinatura-sessao.ts.
"use client";

import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import { faltaSql } from "@/lib/profissionais";
import { caminhoAssinatura, type AssinaturaSessao, type PapelAssinatura, type ResumoSessao } from "@/lib/assinatura-sessao";
import type { AssinaturaImpressa } from "@/lib/planejador-impressao";
import { lerTriagem, type TriagemRegistro } from "@/lib/triagem-hipro";

export const PASTA_ASSINATURAS = "assinaturas";
export const MSG_FALTA_SQL_ASSINATURAS = "Falta rodar o SQL das assinaturas.";

export type EstadoAssinaturas = "carregando" | "sem_sql" | "sem_permissao" | "erro" | "ok";

const COLUNAS = "id, planejamento_id, sessao, papel, nome, profissional_id, registro, imagem, conteudo_hash, resumo, assinada_em";
// A coluna triagem só existe depois do SQL 2026-11-01-triagem-assinatura.sql.
const COLUNAS_COM_TRIAGEM = `${COLUNAS}, triagem`;

/** Erro de coluna que não existe (o SQL da triagem ainda não rodou). */
const semColunaTriagem = (e: { code?: string; message?: string } | null) => !!e && (e.code === "42703" || /triagem/i.test(e.message ?? ""));
/** Erro de função com o parâmetro p_triagem que não existe (o SQL da triagem ainda não rodou). */
const semParametroTriagem = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === "PGRST202" || e.code === "42883" || /could not find the function|does not exist/i.test(e.message ?? ""));

/** Assinaturas dos planejamentos (dono e cliente do portal em dia; para os outros, "sem_permissao"). */
export function useAssinaturasSessao(planoIds: string[], ativo: boolean) {
  const chave = planoIds.filter(Boolean).sort().join(",");
  const [estado, setEstado] = useState<EstadoAssinaturas>("carregando");
  const [lista, setLista] = useState<AssinaturaSessao[]>([]);
  const [volta, setVolta] = useState(0);

  useEffect(() => {
    if (!ativo) {
      setEstado("sem_permissao");
      return;
    }
    let vivo = true;
    const sb = createClient();
    (async () => {
      // Dono ou cliente do portal em dia (SQL de 21/11/2026); antes dele, só o dono.
      let pode = await sb.rpc("pode_colher_assinaturas");
      if (pode.error && faltaSql(pode.error)) pode = await sb.rpc("pode_assinar_sessao");
      if (!vivo) return;
      if (pode.error) return setEstado(faltaSql(pode.error) ? "sem_sql" : "erro");
      if (!pode.data) return setEstado("sem_permissao");
      const ids = chave ? chave.split(",") : [];
      if (!ids.length) {
        setLista([]);
        return setEstado("ok");
      }
      const buscar = (colunas: string) => sb.from("assinaturas_sessao").select(colunas).in("planejamento_id", ids).order("assinada_em");
      let { data, error } = await buscar(COLUNAS_COM_TRIAGEM);
      if (error && semColunaTriagem(error)) ({ data, error } = await buscar(COLUNAS));
      if (!vivo) return;
      if (error) return setEstado(faltaSql(error) ? "sem_sql" : "erro");
      setLista((data ?? []) as unknown as AssinaturaSessao[]);
      setEstado("ok");
    })().catch(() => vivo && setEstado("erro"));
    return () => {
      vivo = false;
    };
  }, [chave, ativo, volta]);

  const recarregar = useCallback(() => setVolta((v) => v + 1), []);
  return { estado, lista, recarregar };
}

function novoId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
  }
}

export interface DadosAssinatura {
  planoId: string;
  sessao: number;
  papel: PapelAssinatura;
  nome: string;
  profissionalId?: string | null;
  registro?: string | null;
  imagem: Blob;
  hash: string;
  resumo: ResumoSessao;
  /** Só na do paciente: triagem de contraindicações e termo aceito (fora do hash). */
  triagem?: TriagemRegistro | null;
}

/** Sobe a imagem e registra; se o banco recusar, apaga o arquivo. Apaga também o arquivo da assinatura substituída. */
export async function enviarAssinatura(sb: SupabaseClient, d: DadosAssinatura): Promise<void> {
  const caminho = caminhoAssinatura(d.planoId, d.sessao, d.papel, novoId());
  const up = await sb.storage.from(PASTA_ASSINATURAS).upload(caminho, d.imagem, { contentType: "image/png", upsert: false });
  if (up.error) {
    if (/bucket not found/i.test(up.error.message)) throw new Error(MSG_FALTA_SQL_ASSINATURAS);
    throw new Error("Não consegui enviar a assinatura. Confira a internet e tente de novo.");
  }
  const params = {
    p_planejamento_id: d.planoId,
    p_sessao: d.sessao,
    p_papel: d.papel,
    p_nome: d.nome,
    p_profissional_id: d.profissionalId ?? null,
    p_registro: d.registro ?? null,
    p_imagem: caminho,
    p_conteudo_hash: d.hash,
    p_resumo: d.resumo,
    p_aparelho: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 300) : null,
  };
  let { data, error } = await sb.rpc("registrar_assinatura_sessao", d.triagem ? { ...params, p_triagem: d.triagem } : params);
  // Antes do SQL da triagem: guarda a triagem dentro do resumo (o hash não muda,
  // ele é calculado só com o atendimento) e a leitura acha lá (lerTriagem).
  if (error && d.triagem && semParametroTriagem(error)) {
    ({ data, error } = await sb.rpc("registrar_assinatura_sessao", { ...params, p_resumo: { ...d.resumo, triagem: d.triagem } }));
  }
  if (error) {
    await sb.storage.from(PASTA_ASSINATURAS).remove([caminho]);
    throw new Error(faltaSql(error) ? MSG_FALTA_SQL_ASSINATURAS : error.message || "Não consegui registrar a assinatura.");
  }
  const anterior = (data as { anterior?: string | null } | null)?.anterior;
  if (anterior) await sb.storage.from(PASTA_ASSINATURAS).remove([anterior]);
}

/** Apaga a assinatura e o arquivo dela. */
export async function apagarAssinatura(sb: SupabaseClient, id: string): Promise<void> {
  const { data, error } = await sb.rpc("excluir_assinatura_sessao", { p_id: id });
  if (error) throw new Error(error.message || "Não consegui apagar a assinatura.");
  const caminho = (data as { caminho?: string } | null)?.caminho;
  if (caminho) await sb.storage.from(PASTA_ASSINATURAS).remove([caminho]);
}

/**
 * Antes de apagar planejamentos: guarda os caminhos das imagens das
 * assinaturas deles (o banco apaga as linhas junto). Depois de apagar,
 * chame a função devolvida para remover os arquivos.
 */
export async function prepararLimpezaAssinaturas(sb: SupabaseClient, planoIds: string[]): Promise<() => Promise<void>> {
  if (!planoIds.length) return async () => {};
  const { data, error } = await sb.from("assinaturas_sessao").select("imagem").in("planejamento_id", planoIds);
  const caminhos = error ? [] : (data ?? []).map((r: { imagem: string }) => r.imagem).filter(Boolean);
  // Assinaturas da triagem pelo link (sem o SQL dela, a consulta falha e nada muda).
  const links = await sb.from("triagens_link").select("imagem").in("planejamento_id", planoIds);
  if (!links.error) caminhos.push(...(links.data ?? []).map((r: { imagem: string | null }) => r.imagem ?? "").filter(Boolean));
  return async () => {
    if (caminhos.length) await sb.storage.from(PASTA_ASSINATURAS).remove(caminhos);
  };
}

function blobParaDataUrl(b: Blob): Promise<string> {
  return new Promise((ok, falha) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => falha(r.error);
    r.readAsDataURL(b);
  });
}

/** Assinaturas prontas para a impressão (imagens baixadas como data URL). */
export async function paraImpressao(sb: SupabaseClient, lista: AssinaturaSessao[]): Promise<AssinaturaImpressa[]> {
  return Promise.all(
    lista.map(async (a) => {
      let src = "";
      try {
        const { data } = await sb.storage.from(PASTA_ASSINATURAS).download(a.imagem);
        if (data) src = await blobParaDataUrl(data);
      } catch {
        // sem a imagem, sai o nome, o registro e a data
      }
      return { papel: a.papel, nome: a.nome, registro: a.registro, assinadaEm: a.assinada_em, src, hash: a.conteudo_hash, triagem: lerTriagem(a) };
    })
  );
}

/** URL assinada (10 min) para mostrar a imagem na tela. */
export async function urlDaAssinatura(sb: SupabaseClient, caminho: string): Promise<string | null> {
  const { data } = await sb.storage.from(PASTA_ASSINATURAS).createSignedUrl(caminho, 600);
  return data?.signedUrl ?? null;
}

/** Imagem da pasta "assinaturas" como data URL (vazio se não deu para baixar). */
export async function imagemComoDataUrl(sb: SupabaseClient, caminho: string | null | undefined): Promise<string> {
  if (!caminho) return "";
  try {
    const { data } = await sb.storage.from(PASTA_ASSINATURAS).download(caminho);
    return data ? await blobParaDataUrl(data) : "";
  } catch {
    return "";
  }
}

const COLUNAS_LINK = "id, token, planejamento_id, sessao, created_at, expira_em, respondida_em, nome, triagem, imagem";
export const MSG_FALTA_SQL_TRIAGEM_LINK = "Falta rodar o SQL da triagem por link.";

/** Links de triagem e termo de um planejamento (triagens_link). Sem o SQL: "sem_sql". */
export function useLinksTriagem(planoId: string | null, ativo: boolean) {
  const [estado, setEstado] = useState<"carregando" | "sem_sql" | "erro" | "ok">("carregando");
  const [lista, setLista] = useState<import("@/lib/triagem-link").LinkTriagem[]>([]);
  const [volta, setVolta] = useState(0);
  useEffect(() => {
    if (!ativo || !planoId) {
      setLista([]);
      setEstado("ok");
      return;
    }
    let vivo = true;
    createClient()
      .from("triagens_link")
      .select(COLUNAS_LINK)
      .eq("planejamento_id", planoId)
      .order("created_at")
      .then(({ data, error }) => {
        if (!vivo) return;
        if (error) return setEstado(faltaSql(error) || /triagens_link/i.test(error.message ?? "") ? "sem_sql" : "erro");
        setLista((data ?? []) as import("@/lib/triagem-link").LinkTriagem[]);
        setEstado("ok");
      });
    return () => {
      vivo = false;
    };
  }, [planoId, ativo, volta]);
  const recarregar = useCallback(() => setVolta((v) => v + 1), []);
  return { estado, lista, recarregar };
}
