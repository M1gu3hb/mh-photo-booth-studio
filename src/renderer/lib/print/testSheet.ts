import { paperByKey, PRINT_DPI, QUICK_PRINT_PAPER_KEY } from '@shared/constants/print';
import { canvasBytes } from '@renderer/lib/composition/loadImage';

export interface TestSheet {
  png: ArrayBuffer;
  width: number;
  height: number;
}

/*
 * Printed-paper colors (not UI theme): black ink on white paper, a gray
 * full-bleed band, plus the four inkjet primaries so the operator can spot a
 * clogged color head.
 */
const PAPER = 'white';
const INK = 'black';
const BAND = 'silver';
const GUIDE = 'gray';
const SWATCHES = ['cyan', 'magenta', 'yellow', 'black'] as const;

const MM_PER_INCH = 25.4;
const mm = (value: number): number => Math.round((value * PRINT_DPI) / MM_PER_INCH);

/**
 * Borderless drivers (Epson "Expansión", Canon "Extensión", HP) enlarge the page
 * and crop ~1–3 mm per side, so nothing important may touch the edge:
 *  - a gray band runs edge to edge (BAND_MM wide): any WHITE edge means the
 *    printer is not borderless or the page was shrunk;
 *  - thin black lines inside the band at 1, 2, 3 and 5 mm show how much each
 *    side lost (count the surviving lines; the innermost is 5 mm);
 *  - the corner marks start at 4 mm: they must print complete.
 */
const BAND_MM = 7;
const GUIDE_MM = [1, 2, 3, 5] as const;
const CORNER_MM = 4;
const CORNER_LEN = 140; // px
const CORNER_THICK = 18; // px
const GUIDE_LINE = 3; // px

function drawEdgeBand(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const band = mm(BAND_MM);
  ctx.fillStyle = BAND;
  ctx.fillRect(0, 0, w, band);
  ctx.fillRect(0, h - band, w, band);
  ctx.fillRect(0, 0, band, h);
  ctx.fillRect(w - band, 0, band, h);

  ctx.strokeStyle = INK;
  ctx.lineWidth = GUIDE_LINE;
  for (const inset of GUIDE_MM) {
    const d = mm(inset);
    ctx.strokeRect(d, d, w - 2 * d, h - 2 * d);
  }
}

function drawCornerMarks(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = INK;
  const o = mm(CORNER_MM);
  const corners: [number, number, number, number][] = [
    [0, 0, 1, 1],
    [w, 0, -1, 1],
    [0, h, 1, -1],
    [w, h, -1, -1]
  ];
  for (const [x, y, dx, dy] of corners) {
    const hx = dx > 0 ? x + o : x - o - CORNER_LEN;
    const hy = dy > 0 ? y + o : y - o - CORNER_THICK;
    ctx.fillRect(hx, hy, CORNER_LEN, CORNER_THICK);
    const vx = dx > 0 ? x + o : x - o - CORNER_THICK;
    const vy = dy > 0 ? y + o : y - o - CORNER_LEN;
    ctx.fillRect(vx, vy, CORNER_THICK, CORNER_LEN);
  }
}

interface TextLine {
  size: number;
  bold?: boolean;
  text: string;
}

function drawCenteredLines(ctx: CanvasRenderingContext2D, lines: TextLine[], startY: number, w: number): void {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = INK;
  let y = startY;
  for (const line of lines) {
    ctx.font = `${line.bold ? 'bold ' : ''}${line.size}px sans-serif`;
    ctx.fillText(line.text, w / 2, y);
    y += line.size * 1.45;
  }
}

/**
 * 4×6 portrait test sheet (1200×1800 px @ 300 DPI): full-bleed gray band with
 * 1/2/3/5 mm guide lines, corner marks at 4 mm, a center cross + the 2×6 cut
 * line, CMYK swatches and instructions. Printed through the SAME adapter as
 * guest photos.
 */
export async function buildTestSheet(printerName: string | null): Promise<TestSheet> {
  const paper = paperByKey(QUICK_PRINT_PAPER_KEY);
  const w = paper.widthPx;
  const h = paper.heightPx;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo crear la hoja de prueba.');

  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, w, h);
  drawEdgeBand(ctx, w, h);
  drawCornerMarks(ctx, w, h);

  // Center cross + dashed cut ticks (top/bottom) for "2 por hoja" strips.
  const band = mm(BAND_MM);
  ctx.strokeStyle = GUIDE;
  ctx.lineWidth = 3;
  ctx.setLineDash([24, 18]);
  ctx.beginPath();
  ctx.moveTo(w / 2, band);
  ctx.lineTo(w / 2, 240);
  ctx.moveTo(w / 2, h - 240);
  ctx.lineTo(w / 2, h - band);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = INK;
  ctx.beginPath();
  ctx.moveTo(w / 2 - 60, h / 2);
  ctx.lineTo(w / 2 + 60, h / 2);
  ctx.moveTo(w / 2, h / 2 - 60);
  ctx.lineTo(w / 2, h / 2 + 60);
  ctx.stroke();

  // CMYK swatches.
  const size = 120;
  const gap = 24;
  const rowW = SWATCHES.length * size + (SWATCHES.length - 1) * gap;
  SWATCHES.forEach((color, i) => {
    ctx.fillStyle = color;
    ctx.fillRect((w - rowW) / 2 + i * (size + gap), h - 470, size, size);
  });

  const stamp = new Date().toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
  drawCenteredLines(
    ctx,
    [
      { size: 76, bold: true, text: 'HOJA DE PRUEBA' },
      { size: 56, bold: true, text: '4 × 6 in (10 × 15 cm)' },
      { size: 40, text: printerName ?? 'Sin impresora (solo imagen)' },
      { size: 34, text: stamp }
    ],
    330,
    w
  );
  drawCenteredLines(
    ctx,
    [
      { size: 34, bold: true, text: 'Sin borde blanco: la franja gris llega al borde.' },
      { size: 30, text: 'Es normal que se recorten 1–3 mm (sin bordes).' },
      { size: 30, text: 'Líneas en la franja: 1, 2, 3 y 5 mm del borde.' },
      { size: 30, text: 'Las 4 marcas negras de esquina, completas.' },
      { size: 28, text: 'Si hay borde blanco o sale chico: Windows →' },
      { size: 28, text: 'Impresoras → Preferencias: 4×6 sin bordes, Foto.' }
    ],
    1020,
    w
  );

  return { png: await canvasBytes(canvas, 'image/png'), width: w, height: h };
}
