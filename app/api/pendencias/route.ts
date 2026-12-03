import { NextResponse } from "next/server";
import { carregarAvisosAbertos, podeVerAvisos } from "@/lib/carregar-pendencias";

// Número do sino: quantos avisos do "Precisa de você" estão abertos (mesma
// conta do Dashboard), quantos são urgentes e quantas notificações não foram lidas.
// Com ?lista=1 devolve também os avisos (cartões ao abrir o app, AvisosAoAbrir).
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const comLista = new URL(request.url).searchParams.get("lista") === "1";
  if (!(await podeVerAvisos())) return NextResponse.json({ total: 0, urgentes: 0, naoLidas: 0, ...(comLista ? { avisos: [] } : {}) });
  try {
    const { avisos, naoLidas } = await carregarAvisosAbertos();
    return NextResponse.json({
      total: avisos.length,
      urgentes: avisos.filter((a) => a.nivel === "urgente").length,
      naoLidas,
      ...(comLista ? { avisos } : {}),
    });
  } catch {
    return NextResponse.json({ erro: "Não consegui contar os avisos." }, { status: 500 });
  }
}
