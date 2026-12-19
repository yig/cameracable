import { inkColors, inkCoverage, type Pixels } from './colors';
import { fitSize, installedFonts, renderMask, type FontCandidate } from './fonts';
import type { StyledLine, TextLine } from './layout';
import { blurredMatch, chooseFonts, harmonizeSizes, inkBound, inkRows } from './match';

/** Lines whose ink is shorter than this (pixels) are too small to tell fonts apart. */
const MIN_MATCH_HEIGHT = 7;
/** At most this many lines are compared against every font (the longest). */
const MAX_MATCH_LINES = 12;

/**
 * Find the look of each recognized line: background and text colours, and
 * the installed font, weight and size that best reproduce its ink. Lines on
 * a busy background or with too little contrast are left out, so the camera
 * image shows there instead.
 */
export async function styleLines(
  img: Pixels,
  lines: TextLine[],
  fonts: FontCandidate[] = installedFonts(),
): Promise<StyledLine[]> {
  // Rendering hundreds of candidates takes a while: give the frame loop
  // its turn every few milliseconds.
  let slice = performance.now();
  const yieldNow = async () => {
    if (performance.now() - slice < 12) return;
    await new Promise((r) => setTimeout(r, 0));
    slice = performance.now();
  };
  interface Measured {
    line: TextLine;
    rect: { x0: number; y0: number; w: number; h: number };
    colors: NonNullable<ReturnType<typeof inkColors>>;
    mask: Float32Array;
    inkHeight: number; // fraction of the image height
  }
  const measured: Measured[] = [];
  for (let line of lines) {
    const hPx = (line.box.y1 - line.box.y0) * img.height;
    const pad = Math.max(2, Math.round(0.2 * hPx));
    const x0 = Math.max(0, Math.floor(line.box.x0 * img.width) - pad);
    const y0 = Math.max(0, Math.floor(line.box.y0 * img.height) - pad);
    const x1 = Math.min(img.width, Math.ceil(line.box.x1 * img.width) + pad);
    const y1 = Math.min(img.height, Math.ceil(line.box.y1 * img.height) + pad);
    if (x1 - x0 < 4 || y1 - y0 < 4) continue;
    const pr = { x0, y0, x1, y1 };
    const colors = inkColors(img, pr);
    if (!colors || colors.contrast < 0.25 || colors.backgroundNoise > 0.06) continue;
    const rect = { x0, y0, w: x1 - x0, h: y1 - y0 };
    const mask = inkCoverage(img, pr, colors);
    const rows = inkRows(mask, rect.w, rect.h);
    line = trimEnds(line, mask, rect, img.width, hPx);
    const inkHeight = rows ? (rows[1] - rows[0]) / img.height : line.box.y1 - line.box.y0;
    measured.push({ line, rect, colors, mask, inkHeight });
  }
  if (measured.length === 0 || fonts.length === 0) return [];

  // Score the longest legible lines against every font.
  const scored = measured
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => m.inkHeight * img.height >= MIN_MATCH_HEIGHT)
    .sort((a, b) => b.m.line.text.length - a.m.line.text.length)
    .slice(0, MAX_MATCH_LINES);
  const score = async (m: Measured, font: FontCandidate) => {
    const size = fitSize(m.line.text, font, m.inkHeight);
    const { mask, stretch } = renderMask(m.line, font, size, img.width, img.height, m.rect);
    const s = blurredMatch(m.mask, mask, m.rect.w, m.rect.h) - 0.5 * stretch;
    await yieldNow();
    return s;
  };
  // Regular weights first; bold only for the three best families.
  const total = new Map<string, number>();
  const regular = fonts.filter((f) => f.weight === 400);
  const known = new Map<string, number>(); // "line/family/weight" -> score
  for (const [k, { m }] of scored.entries()) {
    for (const font of regular) {
      const s = await score(m, font);
      known.set(`${k}/${font.family}/400`, s);
      total.set(font.family, (total.get(font.family) ?? 0) + s);
    }
  }
  const top = new Set(
    [...total]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([f]) => f),
  );
  const candidates = fonts.filter((f) => f.weight === 400 || top.has(f.family));
  const scores: number[][] = [];
  for (const [k, { m }] of scored.entries()) {
    const row: number[] = [];
    for (const font of candidates) {
      row.push(known.get(`${k}/${font.family}/${font.weight}`) ?? (await score(m, font)));
    }
    scores.push(row);
  }
  let chosen = new Array<number>(measured.length);
  if (scored.length > 0) {
    const picks = chooseFonts(
      scores,
      scored.map(({ m }) => m.line.text.length),
    );
    // Unscored (small) lines take the font most scored lines use.
    const counts = new Map<number, number>();
    for (const p of picks) counts.set(p, (counts.get(p) ?? 0) + 1);
    const common = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
    chosen = measured.map(() => common);
    scored.forEach(({ i }, k) => (chosen[i] = picks[k]!));
  } else {
    chosen = measured.map(() => 0);
  }

  const sizes: number[] = [];
  for (const [i, m] of measured.entries()) {
    const font = candidates[chosen[i]!]!;
    let size = fitSize(m.line.text, font, m.inkHeight);
    // Measuring at half coverage trims thin blurred tips: try a little larger.
    if (m.inkHeight * img.height >= MIN_MATCH_HEIGHT) {
      let best = -Infinity;
      const base = size;
      for (const f of [0.96, 1, 1.04, 1.08, 1.12]) {
        const { mask } = renderMask(m.line, font, base * f, img.width, img.height, m.rect);
        const score = blurredMatch(m.mask, mask, m.rect.w, m.rect.h);
        if (score > best) {
          best = score;
          size = base * f;
        }
      }
      await yieldNow();
    }
    sizes.push(size);
  }
  const keys = measured.map(
    (_, i) => `${candidates[chosen[i]!]!.family}/${candidates[chosen[i]!]!.weight}`,
  );
  const harmonized = harmonizeSizes(sizes, keys);
  return measured.map((m, i) => {
    const font = candidates[chosen[i]!]!;
    return {
      ...m.line,
      family: font.family,
      weight: font.weight,
      size: harmonized[i]!,
      ink: m.colors.ink,
      background: m.colors.background,
    };
  });
}

/** Trim the outer ends of a line's first and last words to their ink (see inkBound). */
function trimEnds(
  line: TextLine,
  mask: Float32Array,
  rect: { x0: number; y0: number; w: number; h: number },
  imgW: number,
  lineHeightPx: number,
): TextLine {
  if (line.words.length === 0) return line;
  const gap = Math.max(3, Math.round(0.35 * lineHeightPx));
  const col = (x: number) => Math.round(x * imgW) - rect.x0;
  const words = line.words.map((w) => ({ ...w, box: { ...w.box } }));
  const first = words[0]!;
  const last = words[words.length - 1]!;
  first.box.x0 =
    (rect.x0 + inkBound(mask, rect.w, rect.h, col(first.box.x0), col(first.box.x1), 'start', gap)) /
    imgW;
  last.box.x1 =
    (rect.x0 + inkBound(mask, rect.w, rect.h, col(last.box.x0), col(last.box.x1), 'end', gap)) /
    imgW;
  const box = { ...line.box, x0: first.box.x0, x1: last.box.x1 };
  // Keep the baseline's slope over the new extent.
  const slope = (line.baseline[1] - line.baseline[0]) / (line.box.x1 - line.box.x0 || 1);
  const at = (x: number) => line.baseline[0] + slope * (x - line.box.x0);
  return { ...line, words, box, baseline: [at(box.x0), at(box.x1)] };
}
