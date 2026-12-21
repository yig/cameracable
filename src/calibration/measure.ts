/**
 * Turns camera frames of the calibration patterns (patterns.ts) into
 * corrections. Pure: images in, numbers out, unit-tested on simulated
 * cameras. Images are linear-light RGB of the straightened screen (the
 * renderer's statistics images), row 0 at the top.
 */
import { luma, srgbToLinear, type RgbImage } from '../quality/color';
import {
  COLOR_PATCHES,
  RAMP_LEVELS,
  SQUARE_ANGLE,
  WINDOWS,
  colorAt,
  patchRect,
  phases,
  squareGrid,
  windowAt,
} from './patterns';

/** What a calibration measured (any part may be missing). */
export interface CalibrationResult {
  /** Per-location camera reading of the screen's white, linear RGB. */
  white: RgbImage;
  /** Per-location camera reading of the screen's black (haze), linear RGB. */
  black: RgbImage;
  /**
   * Per-channel tone curve: `CURVE_POINTS` samples of the screen's linear
   * level for camera levels 0..1 (after the maps), interleaved RGB.
   */
  curve: Float32Array | null;
  /** 3×3 colour matrix, row-major, applied after the curve. */
  matrix: number[] | null;
  /** Camera blur (Gaussian σ) in pixels of the image it was measured on. */
  blur: number | null;
  /** Relative exposure of each phase (1 = the windows' average). */
  exposures: number[];
}

export const CURVE_POINTS = 33;

/** Expected luma (linear) of each phase at each pixel centre of a w × h image. */
export function templates(width: number, height: number, aspect: number): Float32Array[] {
  return phases(aspect).map((p) => {
    const t = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const [r, g, b] = colorAt(p, (x + 0.5) / width, (y + 0.5) / height, aspect);
        t[y * width + x] = luma(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b));
      }
    }
    return t;
  });
}

/**
 * Which phase a camera image shows: the template it correlates best with,
 * if clearly (correlation above `MIN_MATCH` and `MARGIN` above the next).
 * Frames caught mid-change mix two phases and fail the test.
 */
export function classify(img: RgbImage, tpl: Float32Array[]): number | null {
  const lum = lumaOf(img);
  const scores = tpl
    .map((t, i) => ({ s: correlation(lum, t), i, flat: isFlat(t) }))
    .filter((x) => !x.flat);
  scores.sort((a, b) => b.s - a.s);
  const [best, next] = scores;
  if (best && best.s >= MIN_MATCH && (!next || best.s - next.s >= MARGIN)) return best.i;
  // A uniform template (all white) correlates with nothing: recognize it as
  // a bright frame with no pattern, only the camera's smooth falloff.
  const flat = tpl.findIndex(isFlat);
  if (flat >= 0 && (!best || best.s < 0.5) && spread(lum) > MIN_FLAT_RATIO) return flat;
  return null;
}

/** Dimmest over brightest twentieth of luma: near 1 for an even image. */
function spread(lum: Float32Array): number {
  const s = Float32Array.from(lum).sort();
  const lo = s[Math.floor(0.05 * (s.length - 1))]!;
  const hi = s[Math.floor(0.95 * (s.length - 1))]!;
  return hi > 0 ? lo / hi : 0;
}

function isFlat(t: Float32Array): boolean {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of t) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return hi - lo < 1e-6;
}

/** Vignetting and falloff can dim the corners of a white screen this far. */
const MIN_FLAT_RATIO = 0.5;

const MIN_MATCH = 0.85;
const MARGIN = 0.1;

/** Windows: ignore spots closer than this (normalized) to a black/white edge. */
const EDGE_MARGIN = 0.12;

/**
 * Build the corrections from images of each phase (`samples[i]` holds
 * camera images of phase i, in cycle order). `aspect` is the screen's
 * width / height. Needs the white and window phases; the ramp, colour and
 * squares phases add the curve, matrix and blur.
 */
export function buildCalibration(
  samples: RgbImage[][],
  aspect: number,
  sharp?: { gray: Float32Array; width: number; height: number },
): CalibrationResult | null {
  const ph = phases(aspect);
  const med = samples.map((s) => (s.length ? medianImage(s) : null));
  const white0 = med[0];
  const wins = WINDOWS.map((_, i) => med[1 + i]);
  if (!white0 || wins.some((w) => !w)) return null;
  const { width, height } = white0;
  const n = width * height;
  const at = (p: number): [number, number] => [
    ((p % width) + 0.5) / width,
    (Math.floor(p / width) + 0.5) / height,
  ];

  // Exposure of each phase (white, then the six windows), from the spots
  // that are white and far from edges in both phases of a pair.
  const imgs = [white0, ...(wins as RgbImage[])];
  const isWhite = (k: number, p: number) => {
    if (k === 0) return true;
    const [u, v] = at(p);
    const w = windowAt(WINDOWS[k - 1]!, u, v);
    return !w.black && w.distance >= EDGE_MARGIN;
  };
  const exposures = fitExposures(imgs, isWhite, n);

  const white = blank(width, height);
  const black = blank(width, height);
  for (let p = 0; p < n; p++) {
    const [u, v] = at(p);
    // White: the average over phases where it is white, far from edges.
    let count = 0;
    const sum = [0, 0, 0];
    for (let k = 0; k < imgs.length; k++) {
      if (!isWhite(k, p)) continue;
      for (let c = 0; c < 3; c++) sum[c]! += imgs[k]!.data[3 * p + c]! / exposures[k]!;
      count++;
    }
    for (let c = 0; c < 3; c++) white.data[3 * p + c] = sum[c]! / count;
    // Black: the window that covers it furthest from the window's edge.
    let best = -1;
    let bestD = -1;
    for (let k = 0; k < WINDOWS.length; k++) {
      const w = windowAt(WINDOWS[k]!, u, v);
      if (w.black && w.distance > bestD) {
        bestD = w.distance;
        best = k;
      }
    }
    for (let c = 0; c < 3; c++) {
      black.data[3 * p + c] =
        best < 0 ? 0 : imgs[1 + best]!.data[3 * p + c]! / exposures[1 + best]!;
    }
  }
  const whiteMap = smooth(white);
  const blackMap = smooth(black);
  for (let i = 0; i < blackMap.data.length; i++) {
    blackMap.data[i] = Math.min(blackMap.data[i]!, 0.9 * whiteMap.data[i]!);
  }

  const ramp = med[ph.findIndex((p) => p.name === 'ramp')];
  const colors = med[ph.findIndex((p) => p.name === 'colors')];
  const normalize = (img: RgbImage) => normalized(img, whiteMap, blackMap);
  const curve = ramp ? fitCurve(patchMeans(normalize(ramp))) : null;
  const matrix = colors ? fitMatrix(patchMeans(normalize(colors)), curve) : null;
  const blur = sharp ? measureBlur(sharp.gray, sharp.width, sharp.height) : null;
  return { white: whiteMap, black: blackMap, curve, matrix, blur, exposures };
}

/**
 * Relative exposure per image: least squares on log luma ratios over the
 * spots both images of a pair show as white. Fixed so the window phases
 * (indices 1..) average 1.
 */
export function fitExposures(
  imgs: RgbImage[],
  isWhite: (k: number, p: number) => boolean,
  n: number,
): number[] {
  const m = imgs.length;
  const lum = imgs.map(lumaOf);
  // Normal equations for log exposures e: sum over pairs w (e_k - e_j - r)^2.
  const A = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  const b = new Array<number>(m).fill(0);
  for (let k = 0; k < m; k++) {
    for (let j = k + 1; j < m; j++) {
      let s = 0;
      let cnt = 0;
      for (let p = 0; p < n; p++) {
        if (!isWhite(k, p) || !isWhite(j, p)) continue;
        const a = lum[k]![p]!;
        const c = lum[j]![p]!;
        if (a <= 1e-4 || c <= 1e-4) continue;
        s += Math.log(a / c);
        cnt++;
      }
      if (cnt === 0) continue;
      const r = s / cnt;
      A[k]![k]! += cnt;
      A[j]![j]! += cnt;
      A[k]![j]! -= cnt;
      A[j]![k]! -= cnt;
      b[k]! += cnt * r;
      b[j]! -= cnt * r;
    }
  }
  // Gauge: the window phases' log exposures sum to zero.
  for (let k = 1; k < m; k++) {
    for (let j = 1; j < m; j++) A[k]![j]! += 1;
  }
  const e = solve(A, b) ?? new Array<number>(m).fill(0);
  return e.map(Math.exp);
}

/** Camera reading mapped so the screen's black is 0 and white 1, per channel. */
export function normalized(img: RgbImage, white: RgbImage, black: RgbImage): RgbImage {
  const out = blank(img.width, img.height);
  for (let i = 0; i < out.data.length; i++) {
    const k = black.data[i]!;
    out.data[i] = (img.data[i]! - k) / Math.max(white.data[i]! - k, 1e-4);
  }
  return out;
}

/** Mean colour of the middle of each of the 8 patches (4 × 2 grid). */
export function patchMeans(img: RgbImage): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i < 8; i++) {
    const r = patchRect(i);
    // The middle half of the patch, away from bloom at its edges.
    const x0 = Math.ceil((r.x0 + 0.25 * (r.x1 - r.x0)) * img.width);
    const x1 = Math.floor((r.x1 - 0.25 * (r.x1 - r.x0)) * img.width);
    const y0 = Math.ceil((r.y0 + 0.25 * (r.y1 - r.y0)) * img.height);
    const y1 = Math.floor((r.y1 - 0.25 * (r.y1 - r.y0)) * img.height);
    const s = [0, 0, 0];
    let cnt = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        for (let c = 0; c < 3; c++) s[c]! += img.data[3 * (y * img.width + x) + c]!;
        cnt++;
      }
    }
    out.push(s.map((v) => v / Math.max(1, cnt)) as [number, number, number]);
  }
  return out;
}

/**
 * Tone curve from the ramp patches: per channel, the camera's level of each
 * patch (rescaled so the ramp's own black and white patches are 0 and 1,
 * which absorbs any exposure change) against the screen's true linear
 * level. Monotone, piecewise linear, sampled at CURVE_POINTS.
 */
export function fitCurve(patches: [number, number, number][]): Float32Array {
  const out = new Float32Array(CURVE_POINTS * 3);
  const truth = RAMP_LEVELS.map(srgbToLinear);
  for (let c = 0; c < 3; c++) {
    const lo = patches[RAMP_LEVELS.indexOf(0)]![c]!;
    const hi = patches[RAMP_LEVELS.indexOf(1)]![c]!;
    const span = Math.max(hi - lo, 1e-4);
    let pts = RAMP_LEVELS.map((_, i) => [(patches[i]![c]! - lo) / span, truth[i]!] as const);
    pts = [...pts].sort((a, b) => a[0] - b[0]);
    // Monotone in both coordinates.
    const xs: number[] = [];
    const ys: number[] = [];
    for (const [x, y] of pts) {
      const px = xs.length ? xs[xs.length - 1]! : -Infinity;
      if (x <= px + 1e-3) {
        // The same reading for a brighter patch: the camera clipped. The
        // reading then stands for the brightest of them.
        if (xs.length > 1) ys[ys.length - 1] = Math.max(ys[ys.length - 1]!, y);
        continue;
      }
      xs.push(x);
      ys.push(Math.max(y, ys.length ? ys[ys.length - 1]! : 0));
    }
    for (let i = 0; i < CURVE_POINTS; i++) {
      out[3 * i + c] = interpolate(xs, ys, i / (CURVE_POINTS - 1));
    }
  }
  return out;
}

/** Apply a curve (from fitCurve) to one value of channel c. */
export function applyCurve(curve: Float32Array, c: number, v: number): number {
  const t = Math.max(0, Math.min(1, v)) * (CURVE_POINTS - 1);
  const i = Math.min(CURVE_POINTS - 2, Math.floor(t));
  const f = t - i;
  return curve[3 * i + c]! * (1 - f) + curve[3 * (i + 1) + c]! * f;
}

/**
 * 3×3 colour matrix from the colour patches: least squares from the
 * camera's colours (rescaled by the white and black patches, then through
 * the curve) to the patches' true colours, pulled towards identity, and
 * scaled so white stays white.
 */
export function fitMatrix(
  patches: [number, number, number][],
  curve: Float32Array | null,
): number[] {
  const iw = COLOR_PATCHES.findIndex((p) => p.every((v) => v === 1));
  const ik = COLOR_PATCHES.findIndex((p) => p.every((v) => v === 0));
  const lo = patches[ik]!;
  const hi = patches[iw]!;
  const m = patches.map((p) =>
    p.map((v, c) => {
      const x = (v - lo[c]!) / Math.max(hi[c]! - lo[c]!, 1e-4);
      return curve ? applyCurve(curve, c, x) : Math.max(0, Math.min(1, x));
    }),
  );
  const lambda = 0.05 * patches.length;
  const rows: number[] = [];
  for (let r = 0; r < 3; r++) {
    // (Σ m mᵀ + λI) row = Σ t_r m + λ e_r
    const A = [0, 1, 2].map((i) => [0, 1, 2].map((j) => (i === j ? lambda : 0)));
    const b = [0, 1, 2].map((i) => (i === r ? lambda : 0));
    m.forEach((mi, k) => {
      const t = COLOR_PATCHES[k]![r]!;
      for (let i = 0; i < 3; i++) {
        b[i]! += t * mi[i]!;
        for (let j = 0; j < 3; j++) A[i]![j]! += mi[i]! * mi[j]!;
      }
    });
    const row = solve(A, b) ?? [0, 1, 2].map((i) => (i === r ? 1 : 0));
    // White (the camera's white patch, 1 after rescaling) maps to 1.
    const w = row.reduce((s, v, i) => s + v * m[iw]![i]!, 0);
    rows.push(...row.map((v) => v / (Math.abs(w) > 1e-3 ? w : 1)));
  }
  return rows;
}

/**
 * Camera blur from an image of the squares phase (linear luma, the
 * straightened screen): every edge of every square gives an edge profile,
 * fitted with a blurred step (error function) for its width σ and a small
 * offset (the corners are not exact). Returns the median σ in pixels, or
 * null if too few edges fit.
 */
export function measureBlur(gray: Float32Array, width: number, height: number): number | null {
  const { side, centers } = squareGrid(width / height);
  const half = (side * height) / 2;
  const sigmas: number[] = [];
  for (const [cu, cv] of centers) {
    const cx = cu * width;
    const cy = cv * height;
    for (let k = 0; k < 4; k++) {
      const a = SQUARE_ANGLE + (k * Math.PI) / 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const samples: [number, number][] = [];
      const reach = half + 14;
      const x0 = Math.max(0, Math.floor(cx - reach));
      const x1 = Math.min(width, Math.ceil(cx + reach));
      const y0 = Math.max(0, Math.floor(cy - reach));
      const y1 = Math.min(height, Math.ceil(cy + reach));
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const dx = x + 0.5 - cx;
          const dy = y + 0.5 - cy;
          // Coordinates in the square's frame, this edge facing -x'.
          const xr = dx * ca + dy * sa;
          const yr = -dx * sa + dy * ca;
          const d = xr + half; // < 0 outside (white), > 0 inside (black)
          if (Math.abs(d) > 12 || Math.abs(yr) > 0.6 * half) continue;
          samples.push([d, gray[y * width + x]!]);
        }
      }
      const s = fitEdge(samples);
      if (s !== null) sigmas.push(s);
    }
  }
  if (sigmas.length < 8) return null;
  sigmas.sort((a, b) => a - b);
  return sigmas[Math.floor(sigmas.length / 2)]!;
}

/** Fit 0.5·(1 − erf((d − d0)/(σ√2))) to normalized samples; σ or null. */
export function fitEdge(samples: [number, number][]): number | null {
  const outside = samples.filter(([d]) => d < -8).map(([, v]) => v);
  const inside = samples.filter(([d]) => d > 8).map(([, v]) => v);
  if (outside.length < 10 || inside.length < 10) return null;
  const hi = median(outside);
  const lo = median(inside);
  if (hi - lo < 0.05) return null;
  // Quarter-pixel bins keep the fit fast however many pixels the edge has.
  const bins = new Map<number, { s: number; n: number }>();
  for (const [d, v] of samples) {
    const k = Math.round(d * 4);
    const b = bins.get(k) ?? { s: 0, n: 0 };
    b.s += (v - lo) / (hi - lo);
    b.n++;
    bins.set(k, b);
  }
  const norm = [...bins].map(([k, b]) => [k / 4, b.s / b.n] as const);
  let best = { err: Infinity, s: 0 };
  for (let d0 = -6; d0 <= 6; d0 += 0.25) {
    for (let ls = Math.log(0.3); ls <= Math.log(8); ls += 0.05) {
      const s = Math.exp(ls);
      let err = 0;
      for (const [d, v] of norm) {
        const f = 0.5 * (1 - erf((d - d0) / (s * Math.SQRT2)));
        err += (f - v) * (f - v);
      }
      if (err < best.err) best = { err, s };
    }
  }
  // A poor fit is not an edge (a hand, a reflection).
  return best.err / norm.length < 0.02 ? best.s : null;
}

/** Abramowitz–Stegun 7.1.26, |error| < 1.5e-7. */
export function erf(x: number): number {
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-a * a);
  return s * y;
}

function interpolate(xs: number[], ys: number[], x: number): number {
  if (xs.length === 0) return x;
  if (x <= xs[0]!) return ys[0]! * (xs[0]! > 0 ? x / xs[0]! : 1);
  for (let i = 1; i < xs.length; i++) {
    if (x <= xs[i]!) {
      const f = (x - xs[i - 1]!) / (xs[i]! - xs[i - 1]!);
      return ys[i - 1]! + f * (ys[i]! - ys[i - 1]!);
    }
  }
  return ys[ys.length - 1]!;
}

function medianImage(imgs: RgbImage[]): RgbImage {
  const { width, height } = imgs[0]!;
  const out = blank(width, height);
  const vals = new Array<number>(imgs.length);
  for (let i = 0; i < out.data.length; i++) {
    for (let k = 0; k < imgs.length; k++) vals[k] = imgs[k]!.data[i]!;
    out.data[i] = median(vals);
  }
  return out;
}

/** 5 × 5 box blur per channel, edges clamped: maps vary slowly, noise does not. */
function smooth(img: RgbImage, r = 2): RgbImage {
  const { width, height } = img;
  const out = blank(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = [0, 0, 0];
      let cnt = 0;
      for (let dy = -r; dy <= r; dy++) {
        const yy = Math.min(height - 1, Math.max(0, y + dy));
        for (let dx = -r; dx <= r; dx++) {
          const xx = Math.min(width - 1, Math.max(0, x + dx));
          for (let c = 0; c < 3; c++) s[c]! += img.data[3 * (yy * width + xx) + c]!;
          cnt++;
        }
      }
      for (let c = 0; c < 3; c++) out.data[3 * (y * width + x) + c] = s[c]! / cnt;
    }
  }
  return out;
}

function blank(width: number, height: number): RgbImage {
  return { width, height, data: new Float32Array(width * height * 3) };
}

function lumaOf(img: RgbImage): Float32Array {
  const n = img.width * img.height;
  const out = new Float32Array(n);
  for (let p = 0; p < n; p++)
    out[p] = luma(img.data[3 * p]!, img.data[3 * p + 1]!, img.data[3 * p + 2]!);
  return out;
}

function correlation(a: Float32Array, b: Float32Array): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i]!;
    mb += b[i]!;
  }
  ma /= n;
  mb /= n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i]! - ma;
    const y = b[i]! - mb;
    sab += x * y;
    saa += x * x;
    sbb += y * y;
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Gaussian elimination with partial pivoting; null if singular. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[p]![c]!)) p = r;
    if (Math.abs(M[p]![c]!) < 1e-12) return null;
    [M[c], M[p]] = [M[p]!, M[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / M[c]![c]!;
      for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}
