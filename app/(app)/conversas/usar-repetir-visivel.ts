// Atualização das telas de Conversas: sem realtime no app, consulta de novo a cada 15 s
// enquanto a tela está à vista.

import { useEffect } from "react";

/** Repete a função a cada `ms` enquanto a tela está à vista (e uma vez ao voltar). */
export function useRepetirVisivel(fn: () => void, ms = 15000) {
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const ligar = () => {
      if (timer) clearInterval(timer);
      timer = setInterval(() => {
        if (document.visibilityState === "visible") fn();
      }, ms);
    };
    const aoMudar = () => {
      if (document.visibilityState === "visible") fn();
    };
    ligar();
    document.addEventListener("visibilitychange", aoMudar);
    return () => {
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", aoMudar);
    };
  }, [fn, ms]);
}
