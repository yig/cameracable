import type { Rgb } from './layout';

/** An RGBA image, row 0 at the top. */
export interface Pixels {
  width: number;
  height: number;
  rgba: ArrayLike<number>;
}

/** A pixel rectangle: x0, y0 inclusive, x1, y1 exclusive. */
export interface PixelRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface InkColors {
  ink: Rgb;
  background: Rgb;
  /** Brightness difference between ink and background, 0..1. */
  contrast: number;
  /** Spread of the background's brightness (0 = perfectly flat). */
  backgroundNoise: number;
}

const luma = (r: number, g: number, b: number) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/**
 * Text and background colours inside `rect`: two clusters of brightness, the
 * larger one the background. Edge pixels of the strokes are blends of the
 * two, so the ink colour comes from the stroke cores near its cluster's extreme
 * and the background from the middle band of its cluster.
 */
export function inkColors(img: Pixels, rect: PixelRect): InkColors | null {
  const lum: number[] = [];
  const idx: number[] = [];
  for (let y = Math.max(0, rect.y0); y < Math.min(img.height, rect.y1); y++) {
    for (let x = Math.max(0, rect.x0); x < Math.min(img.width, rect.x1); x++) {
      const i = (y * img.width + x) * 4;
      lum.push(luma(img.rgba[i]!, img.rgba[i + 1]!, img.rgba[i + 2]!));
      idx.push(i);
    }
  }
  if (lum.length < 8) return null;
  // Two-means on brightness, started at the extremes.
  // A loop, not Math.min(...lum): a line at high resolution has more pixels
  // than a call can take arguments.
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of lum) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (hi - lo < 1e-3) return null;
  let split = (lo + hi) / 2;
  for (let iter = 0; iter < 10; iter++) {
    let sl = 0,
      nl = 0,
      sh = 0,
      nh = 0;
    for (const v of lum) {
      if (v < split) {
        sl += v;
        nl++;
      } else {
        sh += v;
        nh++;
      }
    }
    if (nl === 0 || nh === 0) break;
    lo = sl / nl;
    hi = sh / nh;
    split = (lo + hi) / 2;
  }
  const dark: number[] = [];
  const light: number[] = [];
  lum.forEach((v, k) => (v < split ? dark : light).push(k));
  const darkInk = dark.length <= light.length;
  // The background's typical colour: stroke edges blend into its cluster
  // on the ink side and noise spreads it on the other, so average the band
  // from 25% to 75% of the way out from the ink (sorted by brightness).
  const bgAll = (darkInk ? light : dark).sort((a, b) =>
    darkInk ? lum[a]! - lum[b]! : lum[b]! - lum[a]!,
  );
  const bgSet = bgAll.slice(
    Math.floor(bgAll.length * 0.25),
    Math.max(1, Math.ceil(bgAll.length * 0.75)),
  );
  const inkSet = darkInk ? dark : light;
  if (inkSet.length === 0) return null;
  // The stroke cores: from 5% to 30% of the way in from the ink cluster's
  // extreme (blends with the background lie beyond; noise lies before).
  inkSet.sort((a, b) => (darkInk ? lum[a]! - lum[b]! : lum[b]! - lum[a]!));
  const core = inkSet.slice(
    Math.floor(inkSet.length * 0.05),
    Math.max(1, Math.ceil(inkSet.length * 0.3)),
  );
  const mean = (set: number[]): Rgb => {
    const s: Rgb = [0, 0, 0];
    for (const k of set) for (let c = 0; c < 3; c++) s[c] = s[c]! + img.rgba[idx[k]! + c]!;
    return s.map((v) => Math.round(v / set.length)) as Rgb;
  };
  const ink = mean(core);
  const background = mean(bgSet);
  const bgLum = bgSet.reduce((s, k) => s + lum[k]!, 0) / bgSet.length;
  const noise = Math.sqrt(bgSet.reduce((s, k) => s + (lum[k]! - bgLum) ** 2, 0) / bgSet.length);
  return {
    ink,
    background,
    contrast: Math.abs(luma(...ink) - luma(...background)),
    backgroundNoise: noise,
  };
}

/**
 * How much of each pixel in `rect` is ink, 0..1: its position between the
 * background and ink colours (row-major, rect-sized).
 */
export function inkCoverage(img: Pixels, rect: PixelRect, colors: InkColors): Float32Array {
  const w = rect.x1 - rect.x0;
  const h = rect.y1 - rect.y0;
  const out = new Float32Array(w * h);
  const d = colors.ink.map((v, c) => v - colors.background[c]!);
  const dd = d[0]! ** 2 + d[1]! ** 2 + d[2]! ** 2 || 1;
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.max(0, rect.y0 + y));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.max(0, rect.x0 + x));
      const i = (sy * img.width + sx) * 4;
      let t = 0;
      for (let c = 0; c < 3; c++) t += (img.rgba[i + c]! - colors.background[c]!) * d[c]!;
      out[y * w + x] = Math.min(1, Math.max(0, t / dd));
    }
  }
  return out;
}
