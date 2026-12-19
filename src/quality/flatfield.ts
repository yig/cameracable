import { luma, type RgbImage } from './color';

/** c0 + c1 u + c2 v + c3 u² + c4 uv + c5 v², with u, v in 0..1 (top-left origin). */
export type FieldCoeffs = readonly [number, number, number, number, number, number];
export const FLAT_FIELD: FieldCoeffs = [1, 0, 0, 0, 0, 0];

export function evalField(c: FieldCoeffs, u: number, v: number): number {
  return c[0] + c[1] * u + c[2] * v + c[3] * u * u + c[4] * u * v + c[5] * v * v;
}

const terms = (u: number, v: number): number[] => [1, u, v, u * u, u * v, v * v];

/**
 * Estimate the screen's smooth brightness falloff (lens vignetting, viewing
 * angle) from its background: bright, locally flat pixels. Fits a quadratic
 * surface, refitting a few times without pixels clearly darker than the fit
 * (text, images). The result is scaled so its maximum over the screen is 1;
 * dividing by it lifts dim regions to match the brightest.
 *
 * Returns FLAT_FIELD when the background does not cover all four quadrants
 * well enough to extrapolate safely, or when the fit falls below `minRatio`
 * of its maximum anywhere (more falloff than content-based fits can be
 * trusted with; a known white frame can allow more).
 */
export function fitFlatField(img: RgbImage, minRatio = 0.35): FieldCoeffs {
  const { width: w, height: h } = img;
  const n = w * h;
  if (w < 8 || h < 8) return FLAT_FIELD;
  const lum = new Float32Array(n);
  for (let p = 0; p < n; p++)
    lum[p] = luma(img.data[3 * p]!, img.data[3 * p + 1]!, img.data[3 * p + 2]!);
  const sorted = Float32Array.from(lum).sort();
  const bright = sorted[Math.floor(0.95 * (n - 1))]!;
  if (bright < 0.05) return FLAT_FIELD;

  // Candidates: bright and flat (close to the mean of their 3×3 neighbourhood).
  let idx: number[] = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      const l = lum[p]!;
      if (l < 0.45 * bright) continue;
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += lum[p + dy * w + dx]!;
      if (Math.abs(l - s / 9) < 0.04 * l) idx.push(p);
    }
  }

  let coeffs: number[] | null = null;
  for (let iter = 0; iter < 4; iter++) {
    if (!coversQuadrants(idx, w, h, n)) return FLAT_FIELD;
    coeffs = leastSquares(idx, w, h, lum);
    if (!coeffs) return FLAT_FIELD;
    const c = coeffs;
    const keep = idx.filter((p) => {
      const x = p % w;
      const y = (p - x) / w;
      return lum[p]! > 0.92 * evalField(c as unknown as FieldCoeffs, (x + 0.5) / w, (y + 0.5) / h);
    });
    if (keep.length === idx.length) break;
    idx = keep;
  }
  if (!coeffs) return FLAT_FIELD;

  // Normalise so the brightest point of the surface (sampled on a grid) is 1,
  // and refuse surfaces that dip implausibly (bad extrapolation).
  let max = -Infinity;
  let min = Infinity;
  for (let j = 0; j <= 16; j++) {
    for (let i = 0; i <= 16; i++) {
      const f = evalField(coeffs as unknown as FieldCoeffs, i / 16, j / 16);
      max = Math.max(max, f);
      min = Math.min(min, f);
    }
  }
  if (!(max > 0) || min / max < minRatio) return FLAT_FIELD;
  return coeffs.map((c) => c / max) as unknown as FieldCoeffs;
}

function coversQuadrants(idx: number[], w: number, h: number, n: number): boolean {
  if (idx.length < 0.15 * n) return false;
  const q = [0, 0, 0, 0];
  for (const p of idx) {
    const x = p % w;
    const y = (p - x) / w;
    q[(x < w / 2 ? 0 : 1) + (y < h / 2 ? 0 : 2)]!++;
  }
  return q.every((c) => c >= 0.015 * n);
}

/** Least squares for the 6 coefficients via the normal equations. */
function leastSquares(idx: number[], w: number, h: number, lum: Float32Array): number[] | null {
  const A = Array.from({ length: 6 }, () => new Float64Array(7));
  for (const p of idx) {
    const x = p % w;
    const y = (p - x) / w;
    const t = terms((x + 0.5) / w, (y + 0.5) / h);
    const l = lum[p]!;
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 6; j++) A[i]![j]! += t[i]! * t[j]!;
      A[i]![6]! += t[i]! * l;
    }
  }
  // Gaussian elimination with partial pivoting.
  for (let col = 0; col < 6; col++) {
    let piv = col;
    for (let r = col + 1; r < 6; r++) if (Math.abs(A[r]![col]!) > Math.abs(A[piv]![col]!)) piv = r;
    if (Math.abs(A[piv]![col]!) < 1e-12) return null;
    [A[col], A[piv]] = [A[piv]!, A[col]!];
    for (let r = 0; r < 6; r++) {
      if (r === col) continue;
      const f = A[r]![col]! / A[col]![col]!;
      for (let k = col; k < 7; k++) A[r]![k]! -= f * A[col]![k]!;
    }
  }
  return A.map((row, i) => row[6]! / row[i]!);
}

/** Divide an image by a field (mirrors the color shader). */
export function flatten(img: RgbImage, c: FieldCoeffs): RgbImage {
  const { width: w, height: h } = img;
  const data = new Float32Array(img.data.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const f = Math.min(1.5, Math.max(0.3, evalField(c, (x + 0.5) / w, (y + 0.5) / h)));
      for (let k = 0; k < 3; k++) {
        const i = 3 * (y * w + x) + k;
        data[i] = img.data[i]! / f;
      }
    }
  }
  return { width: w, height: h, data };
}
