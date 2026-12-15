"use client";

// Clientes marcadas como "Especialização" no cadastro (clients.especializacao,
// 15/12/2026). Lido uma vez por aba e guardado; sem o SQL a coluna não existe
// e a lista fica vazia (todas recebem a confirmação de sempre).

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

let cache: Promise<Set<string>> | null = null;

function carregar(): Promise<Set<string>> {
  if (!cache) {
    cache = (async () => {
      const { data, error } = await createClient().from("clients").select("id").eq("especializacao", true);
      if (error) return new Set<string>();
      return new Set((data ?? []).map((c: { id: string }) => c.id));
    })();
  }
  return cache;
}

/** Esquece a lista (depois de mudar a caixinha no cadastro). */
export function esquecerEspecializacao() {
  cache = null;
}

export function useClientesEspecializacao(): Set<string> {
  const [ids, setIds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let vivo = true;
    carregar().then((s) => vivo && setIds(s));
    return () => {
      vivo = false;
    };
  }, []);
  return ids;
}
