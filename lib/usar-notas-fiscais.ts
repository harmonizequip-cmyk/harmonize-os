"use client";

// Carrega as notas fiscais de uma cliente (ficha) para o controle de notas.
// Sem o SQL (tabela notas_fiscais), devolve lista vazia e faltaSql = true.

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { ehFaltaSqlNotas, type NotaFiscal } from "@/lib/notas-fiscais";

export function useNotasFiscaisDaCliente(clientId: string) {
  const [notas, setNotas] = useState<NotaFiscal[]>([]);
  const [faltaSql, setFaltaSql] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const recarregar = useCallback(async () => {
    const supabase = createClient();
    const { data, error } = await supabase.from("notas_fiscais").select("*").eq("client_id", clientId).order("created_at");
    if (error) {
      if (ehFaltaSqlNotas(error)) setFaltaSql(true);
      else setErro(error.message);
      setNotas([]);
      return;
    }
    setFaltaSql(false);
    setErro(null);
    setNotas((data ?? []) as NotaFiscal[]);
  }, [clientId]);

  useEffect(() => {
    recarregar();
  }, [recarregar]);

  return { notas, faltaSql, erro, recarregar };
}
