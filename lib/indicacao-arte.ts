import { roundedRectPath } from "./availability-image";
import { NIVEIS_INDICACAO, PERCENTUAL_INDICACAO, DIAS_LINK_INDICACAO } from "./indicacao";

// ============================================================
// ARTES DO PROGRAMA DE INDICAÇÃO (03/12/2026, pedido do dono)
//
// 1. "programa": o dono manda à cliente; explica que quem indica ganha
//    10%, 15% da 5ª e 20% da 10ª indicada que alugou, em degraus.
// 2. "presente": a cliente manda à colega; "você ganhou 10%" com o nome
//    de quem indicou. O link vai no texto que acompanha a imagem.
// Fundo escuro da marca (petróleo para violeta) com o dourado do prêmio.
// ============================================================

export type TipoArteIndicacao = "programa" | "presente";

const FONTE = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const W = 1080;
const M = 70;
const COR = {
  fundo1: "#06303a",
  fundo2: "#0e6f78",
  fundo3: "#5b3f9e",
  turquesa: "#51d3da",
  ouro: "#f7c948",
  ouroEscuro: "#d99a14",
  branco: "#ffffff",
  suave: "rgba(255,255,255,0.78)",
  vidro: "rgba(255,255,255,0.10)",
  borda: "rgba(255,255,255,0.22)",
};

function quebrar(ctx: CanvasRenderingContext2D, texto: string, largura: number): string[] {
  const linhas: string[] = [];
  let atual = "";
  for (const p of texto.split(/\s+/).filter(Boolean)) {
    const teste = atual ? `${atual} ${p}` : p;
    if (ctx.measureText(teste).width <= largura || !atual) atual = teste;
    else {
      linhas.push(atual);
      atual = p;
    }
  }
  if (atual) linhas.push(atual);
  return linhas;
}

/** Texto centralizado com quebra; devolve o y depois da última linha. */
function centro(ctx: CanvasRenderingContext2D, texto: string, y: number, fonte: string, cor: string, largura = W - M * 2, altura = 1.25): number {
  ctx.font = fonte;
  ctx.fillStyle = cor;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const px = Number(/(\d+)px/.exec(fonte)?.[1] ?? 30);
  for (const l of quebrar(ctx, texto, largura)) {
    ctx.fillText(l, W / 2, y + px);
    y += px * altura;
  }
  return y;
}

function ouro(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const g = ctx.createLinearGradient(x, y, x + w, y + h);
  g.addColorStop(0, "#ffe08a");
  g.addColorStop(0.5, COR.ouro);
  g.addColorStop(1, COR.ouroEscuro);
  return g;
}

function fundo(ctx: CanvasRenderingContext2D, H: number) {
  const g = ctx.createLinearGradient(0, 0, W * 0.4, H);
  g.addColorStop(0, COR.fundo1);
  g.addColorStop(0.55, COR.fundo2);
  g.addColorStop(1, COR.fundo3);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const brilho = (x: number, y: number, r: number, cor: string) => {
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, cor);
    rg.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = rg;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  };
  brilho(W * 0.85, 160, 480, "rgba(81,211,218,0.35)");
  brilho(80, H * 0.45, 420, "rgba(247,201,72,0.14)");
  brilho(W * 0.9, H * 0.9, 520, "rgba(160,120,230,0.30)");
  // Confete discreto.
  const cores = ["rgba(247,201,72,0.55)", "rgba(81,211,218,0.55)", "rgba(255,255,255,0.35)"];
  let s = 7;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  for (let i = 0; i < 120; i++) {
    const x = rnd() * W;
    const y = rnd() * H;
    if (x > M - 10 && x < W - M + 10) continue; // só nas bordas, longe do texto
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rnd() * Math.PI);
    ctx.fillStyle = cores[i % 3];
    ctx.fillRect(-7, -3, 14 + rnd() * 10, 6);
    ctx.restore();
  }
}

function vidro(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r = 30) {
  roundedRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = COR.vidro;
  ctx.fill();
  ctx.strokeStyle = COR.borda;
  ctx.lineWidth = 2;
  ctx.stroke();
}

function logoTopo(ctx: CanvasRenderingContext2D, logo: HTMLImageElement | null, y: number): number {
  if (logo && logo.width > 0) {
    const lw = 340;
    const lh = (logo.height / logo.width) * lw;
    ctx.drawImage(logo, (W - lw) / 2, y, lw, lh);
    return y + lh + 44;
  }
  return centro(ctx, "Harmonize", y, `italic 700 60px ${FONTE}`, COR.branco) + 30;
}

function selo(ctx: CanvasRenderingContext2D, texto: string, y: number, cor = COR.turquesa): number {
  ctx.font = `800 26px ${FONTE}`;
  const w = ctx.measureText(texto).width + 64;
  roundedRectPath(ctx, (W - w) / 2, y, w, 52, 26);
  ctx.fillStyle = "rgba(255,255,255,0.12)";
  ctx.fill();
  ctx.strokeStyle = cor;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = cor;
  ctx.textAlign = "center";
  ctx.fillText(texto, W / 2, y + 36);
  return y + 52;
}

function estrela(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, cor: string | CanvasGradient) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 === 0 ? r : r * 0.45;
    ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
  }
  ctx.closePath();
  ctx.fillStyle = cor;
  ctx.fill();
}

function passos(ctx: CanvasRenderingContext2D, titulo: string, itens: string[], y: number): number {
  const h = 96 + itens.length * 96;
  vidro(ctx, M, y, W - M * 2, h);
  ctx.textAlign = "left";
  ctx.fillStyle = COR.turquesa;
  ctx.font = `800 28px ${FONTE}`;
  ctx.fillText(titulo.toUpperCase(), M + 44, y + 64);
  itens.forEach((t, i) => {
    const cy = y + 132 + i * 96;
    ctx.beginPath();
    ctx.arc(M + 74, cy, 30, 0, Math.PI * 2);
    ctx.fillStyle = ouro(ctx, M + 44, cy - 30, 60, 60);
    ctx.fill();
    ctx.fillStyle = COR.fundo1;
    ctx.textAlign = "center";
    ctx.font = `900 30px ${FONTE}`;
    ctx.fillText(String(i + 1), M + 74, cy + 11);
    ctx.textAlign = "left";
    ctx.fillStyle = COR.branco;
    ctx.font = `600 30px ${FONTE}`;
    const ls = quebrar(ctx, t, W - M * 2 - 170);
    ls.slice(0, 2).forEach((l, j) => ctx.fillText(l, M + 128, cy + 11 - (ls.length > 1 ? 18 : 0) + j * 38));
  });
  return y + h;
}

function recortar(canvas: HTMLCanvasElement, altura: number): HTMLCanvasElement {
  const final = document.createElement("canvas");
  final.width = W;
  final.height = Math.ceil(altura);
  const ctx = final.getContext("2d")!;
  fundo(ctx, final.height);
  ctx.drawImage(canvas, 0, 0);
  return final;
}

/** Rótulo do degrau: "1ª a 4ª", "5ª a 9ª", "10ª em diante". */
export function rotulosDosNiveis(): { percentual: number; rotulo: string }[] {
  return NIVEIS_INDICACAO.map((nv, i) => {
    const prox = NIVEIS_INDICACAO[i + 1];
    return { percentual: nv.percentual, rotulo: prox ? `${nv.aPartirDa}ª a ${prox.aPartirDa - 1}ª` : `${nv.aPartirDa}ª em diante` };
  });
}

/** Arte 1: o programa, para o dono mandar à cliente. */
export function drawArteProgramaIndicacao(logo: HTMLImageElement | null): HTMLCanvasElement {
  const H = 2400;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!; // fundo transparente: o recorte pinta o fundo na altura certa

  let y = logoTopo(ctx, logo, 64);
  y = selo(ctx, "PROGRAMA DE INDICAÇÃO", y) + 30;
  y = centro(ctx, "Indique e ganhe", y, `900 104px ${FONTE}`, COR.branco, W - M * 2, 1.05);
  const max = NIVEIS_INDICACAO[NIVEIS_INDICACAO.length - 1].percentual;
  ctx.font = `900 92px ${FONTE}`;
  const t = `até ${max}% OFF`;
  const tw = ctx.measureText(t).width;
  ctx.fillStyle = ouro(ctx, (W - tw) / 2, y, tw, 92);
  ctx.textAlign = "center";
  ctx.fillText(t, W / 2, y + 96);
  y += 128;
  y = centro(ctx, "Cada colega que você indicar e alugar o HIPRO vira desconto na sua próxima locação.", y, `500 34px ${FONTE}`, COR.suave, W - M * 2 - 60, 1.35) + 40;

  // Degraus: quanto mais indica, mais ganha.
  const niveis = rotulosDosNiveis();
  const base = y + 470;
  const gap = 26;
  const bw = (W - M * 2 - gap * (niveis.length - 1)) / niveis.length;
  niveis.forEach((nv, i) => {
    const bh = 250 + i * 95;
    const x = M + i * (bw + gap);
    const top = base - bh;
    const ultimo = i === niveis.length - 1;
    ctx.save();
    ctx.shadowColor = ultimo ? "rgba(247,201,72,0.55)" : "rgba(0,0,0,0.25)";
    ctx.shadowBlur = ultimo ? 40 : 20;
    roundedRectPath(ctx, x, top, bw, bh, 28);
    if (ultimo) ctx.fillStyle = ouro(ctx, x, top, bw, bh);
    else {
      const g = ctx.createLinearGradient(x, top, x, base);
      g.addColorStop(0, i === 0 ? "rgba(81,211,218,0.55)" : "rgba(81,211,218,0.85)");
      g.addColorStop(1, "rgba(255,255,255,0.08)");
      ctx.fillStyle = g;
    }
    ctx.fill();
    ctx.restore();
    if (ultimo) estrela(ctx, x + bw / 2, top - 46, 34, ouro(ctx, x, top - 80, bw, 70));
    ctx.textAlign = "center";
    ctx.fillStyle = ultimo ? COR.fundo1 : COR.branco;
    ctx.font = `900 ${ultimo ? 96 : 84}px ${FONTE}`;
    ctx.fillText(`${nv.percentual}%`, x + bw / 2, top + (ultimo ? 116 : 104));
    ctx.font = `700 26px ${FONTE}`;
    ctx.fillText("de desconto", x + bw / 2, top + (ultimo ? 158 : 146));
    ctx.font = `800 28px ${FONTE}`;
    ctx.fillStyle = ultimo ? COR.fundo1 : COR.branco;
    ctx.fillText(`${nv.rotulo}`, x + bw / 2, base - 62);
    ctx.font = `600 22px ${FONTE}`;
    ctx.fillText("indicação", x + bw / 2, base - 30);
  });
  y = base + 26;
  y = centro(ctx, "Quanto mais colegas alugarem, maior o seu desconto.", y, `700 30px ${FONTE}`, COR.turquesa) + 34;

  // A colega também ganha.
  const hc = 150;
  roundedRectPath(ctx, M, y, W - M * 2, hc, 30);
  ctx.fillStyle = COR.branco;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(M + 86, y + hc / 2, 46, 0, Math.PI * 2);
  ctx.fillStyle = ouro(ctx, M + 40, y + 30, 92, 92);
  ctx.fill();
  ctx.fillStyle = COR.fundo1;
  ctx.textAlign = "center";
  ctx.font = `900 34px ${FONTE}`;
  ctx.fillText(`${PERCENTUAL_INDICACAO}%`, M + 86, y + hc / 2 + 12);
  ctx.textAlign = "left";
  ctx.font = `800 34px ${FONTE}`;
  ctx.fillText("Sua colega também ganha!", M + 160, y + 64);
  ctx.font = `500 28px ${FONTE}`;
  ctx.fillStyle = "#35505a";
  ctx.fillText(`${PERCENTUAL_INDICACAO}% de desconto na primeira locação dela.`, M + 160, y + 106, W - M * 2 - 190);
  y += hc + 34;

  y = passos(
    ctx,
    "Como funciona",
    ["Peça o seu link de indicação à Harmonize", "Mande para as colegas que podem usar o HIPRO", "Ela alugou? Seu desconto fica guardado por 90 dias"],
    y
  ) + 34;
  y = centro(ctx, "Um desconto por locação. Só conta a colega que alugar.", y, `500 24px ${FONTE}`, COR.suave) + 56;
  return recortar(canvas, y);
}

/** Arte 2: o presente, para a cliente mandar à colega (com o nome de quem indicou). */
export function drawArtePresenteColega(logo: HTMLImageElement | null, deQuem: string | null): HTMLCanvasElement {
  const H = 2400;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;

  let y = logoTopo(ctx, logo, 64);
  y = selo(ctx, "VOCÊ GANHOU UM PRESENTE", y, COR.ouro) + 40;

  // Cartão-presente: o "10%" gigante.
  const hc = 520;
  ctx.save();
  ctx.shadowColor = "rgba(247,201,72,0.45)";
  ctx.shadowBlur = 60;
  roundedRectPath(ctx, M, y, W - M * 2, hc, 44);
  ctx.fillStyle = ouro(ctx, M, y, W - M * 2, hc);
  ctx.fill();
  ctx.restore();
  // Fita do presente.
  ctx.fillStyle = "rgba(6,48,58,0.12)";
  ctx.fillRect(W / 2 - 34, y, 68, hc);
  ctx.textAlign = "center";
  ctx.fillStyle = COR.fundo1;
  ctx.font = `900 250px ${FONTE}`;
  ctx.fillText(`${PERCENTUAL_INDICACAO}%`, W / 2, y + 270);
  ctx.font = `900 64px ${FONTE}`;
  ctx.fillText("DE DESCONTO", W / 2, y + 360);
  ctx.font = `600 34px ${FONTE}`;
  ctx.fillText("na sua primeira locação do HIPRO", W / 2, y + 420);
  ctx.font = `700 26px ${FONTE}`;
  ctx.fillStyle = "rgba(6,48,58,0.7)";
  ctx.fillText("CUPOM INDICAÇÃO", W / 2, y + 472);
  y += hc + 40;

  // De quem é o presente.
  const quem = (deQuem ?? "").trim();
  const frase = quem ? `Presente de ${quem}` : "Uma colega indicou você";
  ctx.font = `800 40px ${FONTE}`;
  const fw = Math.min(ctx.measureText(frase).width + 100, W - M * 2);
  roundedRectPath(ctx, (W - fw) / 2, y, fw, 84, 42);
  ctx.fillStyle = COR.branco;
  ctx.fill();
  ctx.fillStyle = COR.fundo1;
  ctx.textAlign = "center";
  ctx.fillText(frase, W / 2, y + 56, fw - 60);
  y += 84 + 30;
  y = centro(ctx, "Ela já usa o HIPRO com a Harmonize e lembrou de você.", y, `500 32px ${FONTE}`, COR.suave) + 44;

  y = passos(
    ctx,
    "Como garantir",
    ["Toque no link que veio com esta imagem", "Preencha o seu cadastro rapidinho", `Marque sua data: os ${PERCENTUAL_INDICACAO}% já estão garantidos`],
    y
  ) + 34;
  y = centro(ctx, `O link vale ${DIAS_LINK_INDICACAO} dias depois de aberto. Desconto válido na primeira locação.`, y, `500 24px ${FONTE}`, COR.suave) + 56;
  return recortar(canvas, y);
}

export async function carregarLogoBranca(): Promise<HTMLImageElement | null> {
  const logo = new Image();
  await new Promise<void>((ok) => {
    logo.onload = () => ok();
    logo.onerror = () => ok();
    logo.src = "/harmonize-logo-full-dark.png";
  });
  return logo.complete && logo.naturalWidth ? logo : null;
}

export function desenharArteIndicacao(tipo: TipoArteIndicacao, logo: HTMLImageElement | null, deQuem: string | null = null) {
  return tipo === "programa" ? drawArteProgramaIndicacao(logo) : drawArtePresenteColega(logo, deQuem);
}
