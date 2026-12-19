import type { StyledLine, TextLine } from './layout';

/**
 * Font families to try, most common on slides and documents first. Only the
 * ones installed on this device are used: the screen being filmed may use
 * a font this device lacks, and then the closest installed one wins.
 */
const FAMILIES = [
  // Free fonts first: on Linux the commercial names below are often aliases
  // of these, and the first name of identical-looking fonts is kept.
  'Inter',
  'Roboto',
  'Open Sans',
  'Liberation Sans',
  'DejaVu Sans',
  'Noto Sans',
  'Carlito',
  'Liberation Serif',
  'DejaVu Serif',
  'Noto Serif',
  'Caladea',
  'Liberation Mono',
  'DejaVu Sans Mono',
  // sans-serif
  'Arial',
  'Helvetica',
  'Helvetica Neue',
  'Segoe UI',
  'SF Pro Text',
  'Calibri',
  'Verdana',
  'Tahoma',
  // serif
  'Times New Roman',
  'Times',
  'Georgia',
  'Cambria',
  // monospace
  'Courier New',
  'Consolas',
  'Menlo',
  'Monaco',
];
const GENERIC = ['sans-serif', 'serif', 'monospace'] as const;
const PROBE = 'Hamburgefonstiv 0123456789 WMwm il1';

export interface FontCandidate {
  /** CSS font-family value, with a generic fallback. */
  family: string;
  weight: 400 | 700;
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function context(w: number, h: number): Context2D {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h).getContext('2d')!;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c.getContext('2d')!;
}

/**
 * Installed families from FAMILIES, plus the generic ones. A family counts
 * as installed if text in it measures unlike the fallback families;
 * families drawn identically (aliases such as Helvetica for Arial) appear
 * once.
 */
export function installedFonts(): FontCandidate[] {
  const ctx = context(8, 8);
  const measure = (font: string) => {
    ctx.font = font;
    const m = ctx.measureText(PROBE);
    return `${m.width.toFixed(2)}/${m.actualBoundingBoxAscent.toFixed(2)}`;
  };
  const families: string[] = [];
  const seen = new Set<string>();
  for (const name of FAMILIES) {
    const quoted = `"${name}"`;
    // A missing font falls back to each generic family in turn; an installed
    // one can match at most one of them (it may be the default serif).
    const differs = GENERIC.filter((g) => measure(`40px ${quoted}, ${g}`) !== measure(`40px ${g}`));
    const installed = differs.length >= 2;
    if (!installed) continue;
    const key = measure(`40px ${quoted}, sans-serif`) + measure(`bold 40px ${quoted}, sans-serif`);
    if (seen.has(key)) continue;
    seen.add(key);
    families.push(`${quoted}, sans-serif`);
  }
  for (const g of GENERIC) {
    const key = measure(`40px ${g}`) + measure(`bold 40px ${g}`);
    if (!seen.has(key)) {
      seen.add(key);
      families.push(g);
    }
  }
  return families.flatMap((family) => [
    { family, weight: 400 as const },
    { family, weight: 700 as const },
  ]);
}

/**
 * Font size (as a fraction of the image height) at which `text` in `font`
 * is `inkHeight` tall (fraction of the image height) from its highest to
 * lowest ink.
 */
export function fitSize(text: string, font: FontCandidate, inkHeight: number): number {
  const ctx = context(8, 8);
  ctx.font = `${font.weight} 100px ${font.family}`;
  const m = ctx.measureText(text);
  const h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  return h > 0 ? (inkHeight * 100) / h : inkHeight;
}

/**
 * Draw a line's words in `ctx` (whose pixel (0,0) is image point (ox, oy)),
 * each one's ink placed at its OCR box on the baseline and stretched to the
 * box's width within ±30%. Returns the mean |log stretch|.
 */
export function drawWords(
  ctx: Context2D,
  line: TextLine,
  font: FontCandidate,
  size: number,
  scaleX: number,
  scaleY: number,
  ox = 0,
  oy = 0,
): number {
  ctx.font = `${font.weight} ${size * scaleY}px ${font.family}`;
  ctx.textBaseline = 'alphabetic';
  const [b0, b1] = line.baseline;
  const lx0 = line.box.x0,
    lw = line.box.x1 - line.box.x0 || 1;
  let stretch = 0;
  for (const w of line.words) {
    // OCR boxes hug the ink, so fit and place the ink, not the advance width.
    const target = (w.box.x1 - w.box.x0) * scaleX;
    const m = ctx.measureText(w.text);
    const inkLeft = m.actualBoundingBoxLeft;
    const natural = inkLeft + m.actualBoundingBoxRight || m.width || 1;
    const s = Math.min(1.3, Math.max(0.7, target / natural));
    stretch += Math.abs(Math.log(target / natural));
    const base = b0 + ((w.box.x0 - lx0) / lw) * (b1 - b0);
    ctx.setTransform(s, 0, 0, 1, (w.box.x0 - ox) * scaleX + inkLeft * s, (base - oy) * scaleY);
    ctx.fillText(w.text, 0, 0);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return stretch / line.words.length;
}

/**
 * Render `line` in `font` as an ink mask the size of the pixel rectangle
 * (x0, y0, w, h) of an image `imgW`×`imgH`, plus the mean width mismatch.
 */
export function renderMask(
  line: TextLine,
  font: FontCandidate,
  size: number,
  imgW: number,
  imgH: number,
  rect: { x0: number; y0: number; w: number; h: number },
): { mask: Float32Array; stretch: number } {
  const ctx = context(rect.w, rect.h);
  ctx.clearRect(0, 0, rect.w, rect.h);
  ctx.fillStyle = '#fff';
  const stretch = drawWords(ctx, line, font, size, imgW, imgH, rect.x0 / imgW, rect.y0 / imgH);
  const data = ctx.getImageData(0, 0, rect.w, rect.h).data;
  const mask = new Float32Array(rect.w * rect.h);
  for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4 + 3]! / 255;
  return { mask, stretch };
}

const css = ([r, g, b]: [number, number, number]) => `rgb(${r},${g},${b})`;

/**
 * Draw styled lines over a `width`×`height` area showing the image: each
 * line's background patch, then its words in its font and colour.
 */
export function drawSharpText(
  ctx: Context2D,
  lines: StyledLine[],
  width: number,
  height: number,
): void {
  // All background patches first, so none covers a neighbouring line's text.
  for (const line of lines) {
    const h = line.box.y1 - line.box.y0;
    // Cover the camera's blurred text, halo included.
    const padX = 0.3 * h,
      padY = 0.2 * h;
    ctx.fillStyle = css(line.background);
    ctx.fillRect(
      (line.box.x0 - padX) * width,
      (line.box.y0 - padY) * height,
      (line.box.x1 - line.box.x0 + 2 * padX) * width,
      (h + 2 * padY) * height,
    );
  }
  for (const line of lines) {
    ctx.fillStyle = css(line.ink);
    drawWords(ctx, line, line, line.size, width, height);
  }
}
