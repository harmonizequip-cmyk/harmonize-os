import { roundedRectPath } from "./availability-image";
import { DEFAULT_PREFERENCIAS, type Preferencias } from "./preferencias";
import type { DadosReservaConfirmada } from "./reserva-confirmada";

// ============================================================
// IMAGEM "RESERVA CONFIRMADA"
//
// Sai quando a taxa de reserva é paga ou isentada (ou pelo botão da janela do
// atendimento), para mandar à cliente pelo WhatsApp. Mesmo estilo do recibo.
// Mostra só "HIPRO", sem o número do aparelho.
// ============================================================

const COR = {
  fundo: "#ffffff",
  tinta: "#1f2937",
  suave: "#6b7280",
  cinzaCard: "#f3f4f6",
  teal: "#2e9a94",
  tealClaro: "#e9f8f7",
  tealBorda: "#b9e6e3",
};
const FONTE = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const LARGURA = 420;
const MARGEM = 20;
const ESCALA = 2;

function carregarLogo(): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = "/harmonize-logo-full.png";
  });
}

/** Diminui a letra até o texto caber na largura. */
function caber(ctx: CanvasRenderingContext2D, texto: string, peso: number, max: number, min: number, largura: number) {
  let t = max;
  ctx.font = `${peso} ${t}px ${FONTE}`;
  while (t > min && ctx.measureText(texto).width > largura) {
    t -= 1;
    ctx.font = `${peso} ${t}px ${FONTE}`;
  }
}

export async function drawReservaConfirmadaImage(
  d: DadosReservaConfirmada,
  cfg: Pick<Preferencias, "empresa"> = DEFAULT_PREFERENCIAS,
): Promise<HTMLCanvasElement> {
  const logo = await carregarLogo();
  const altoLogo = logo ? 56 : 0;
  const linhas: [string, string][] = [["Equipamento", "HIPRO"]];
  if (d.horario) linhas.push(["Horário", d.horario.replace(/^às /, "")]);
  if (d.local) linhas.push(["Local", d.local]);
  if (d.taxa) linhas.push(["Taxa de reserva", d.taxa === "Paga" ? "Paga ✓" : "Isenta"]);
  const altura = 24 + (logo ? altoLogo + 16 : 0) + 86 + 40 + 140 + linhas.length * 60 + 70;

  const canvas = document.createElement("canvas");
  canvas.width = LARGURA * ESCALA;
  canvas.height = altura * ESCALA;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.scale(ESCALA, ESCALA);
  ctx.fillStyle = COR.fundo;
  ctx.fillRect(0, 0, LARGURA, altura);
  const util = LARGURA - MARGEM * 2;

  let y = 24;
  if (logo) {
    const w = Math.min(200, (logo.width / logo.height) * altoLogo);
    ctx.drawImage(logo, (LARGURA - w) / 2, y, w, altoLogo);
    y += altoLogo + 16;
  }

  // Selo com o visto.
  const cx = LARGURA / 2;
  ctx.beginPath();
  ctx.arc(cx, y + 26, 26, 0, Math.PI * 2);
  ctx.fillStyle = COR.teal;
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - 11, y + 27);
  ctx.lineTo(cx - 3, y + 35);
  ctx.lineTo(cx + 12, y + 18);
  ctx.stroke();
  y += 66;

  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = COR.teal;
  ctx.font = `800 20px ${FONTE}`;
  ctx.fillText("RESERVA CONFIRMADA", cx, y + 14);
  y += 40;
  ctx.fillStyle = COR.tinta;
  caber(ctx, d.cliente, 700, 18, 12, util);
  ctx.fillText(d.cliente, cx, y, util);
  y += 20;

  // Cartão principal: a data.
  roundedRectPath(ctx, MARGEM, y, util, 120, 16);
  ctx.fillStyle = COR.tealClaro;
  ctx.fill();
  ctx.strokeStyle = COR.tealBorda;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = COR.teal;
  ctx.font = `600 13px ${FONTE}`;
  ctx.fillText("Data garantida", cx, y + 28);
  caber(ctx, d.data, 800, 32, 18, util - 32);
  ctx.fillText(d.data, cx, y + 70, util - 32);
  ctx.fillStyle = COR.suave;
  caber(ctx, d.diaSemana, 600, 15, 11, util - 32);
  ctx.fillText(d.diaSemana, cx, y + 98, util - 32);
  y += 140;

  for (const [rotulo, valor] of linhas) {
    roundedRectPath(ctx, MARGEM, y, util, 48, 14);
    ctx.fillStyle = COR.cinzaCard;
    ctx.fill();
    ctx.textAlign = "left";
    ctx.fillStyle = COR.suave;
    ctx.font = `500 14px ${FONTE}`;
    ctx.fillText(rotulo, MARGEM + 16, y + 30);
    const larguraRotulo = ctx.measureText(rotulo).width;
    ctx.textAlign = "right";
    ctx.fillStyle = rotulo === "Taxa de reserva" ? COR.teal : COR.tinta;
    const espaco = util - 48 - larguraRotulo;
    caber(ctx, valor, 700, 17, 11, espaco);
    ctx.fillText(valor, MARGEM + util - 16, y + 31, espaco);
    y += 60;
  }

  ctx.textAlign = "center";
  ctx.fillStyle = COR.tinta;
  ctx.font = `600 14px ${FONTE}`;
  ctx.fillText("Te esperamos!", cx, y + 20);
  ctx.fillStyle = COR.suave;
  ctx.font = `500 12px ${FONTE}`;
  if (cfg.empresa.rodapeRecibo) ctx.fillText(cfg.empresa.rodapeRecibo, cx, y + 44, util);
  return canvas;
}
