import type { Quad } from '../geometry/homography';
import { isConvex, orderCorners } from '../geometry/quad';
import type { GrayImage } from './image';
import { intersectLines, signedArea, type Pt } from './polygon';

/**
 * Edge-based screen candidates, for screens the brightness detector cannot
 * see: dark content reaching the screen's edges, or a screen against a
 * surface as bright as itself. Straight edges are found with a Hough
 * transform over thinned gradient pixels, quads are formed from two pairs of
 * roughly opposite lines, and each quad is scored by how much of each side is
 * backed by edge pixels of one consistent polarity.
 */

export interface EdgeCandidate {
  /** Corners in image pixels, TL TR BR BL. */
  quad: Quad;
  /** Edge support, 0..1 (1: every side fully backed by a clean edge). */
  confidence: number;
}

/** Infinite line x·cos θ + y·sin θ = ρ, θ in [0, π). */
export interface HoughLine {
  theta: number;
  rho: number;
  votes: number;
}

export interface Gradient {
  width: number;
  height: number;
  gx: Float32Array;
  gy: Float32Array;
  mag: Float32Array;
  /** Thinned edge pixels (non-maximum suppressed, above the noise floor). */
  edge: Uint8Array;
  /** Minimum magnitude that counts as an edge. */
  threshold: number;
}

/** Sobel gradient with non-maximum suppression and a noise-relative threshold. */
export function gradient(img: GrayImage): Gradient {
  const { width: w, height: h, data } = img;
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const a = data[i - w - 1]!;
      const b = data[i - w]!;
      const c = data[i - w + 1]!;
      const d = data[i - 1]!;
      const f = data[i + 1]!;
      const g = data[i + w - 1]!;
      const hh = data[i + w]!;
      const k = data[i + w + 1]!;
      // Scaled so a step edge of height s gives a peak magnitude near s/2.
      const sx = (c + 2 * f + k - a - 2 * d - g) / 8;
      const sy = (g + 2 * hh + k - a - 2 * b - c) / 8;
      gx[i] = sx;
      gy[i] = sy;
      mag[i] = Math.hypot(sx, sy);
    }
  }
  // Most pixels are flat, so the median magnitude measures noise.
  const sample: number[] = [];
  const stride = Math.max(1, Math.floor((w * h) / 20000));
  for (let i = 0; i < w * h; i += stride) sample.push(mag[i]!);
  sample.sort((p, q) => p - q);
  const median = sample[Math.floor(sample.length / 2)] ?? 0;
  const threshold = Math.max(2, 3 * median);

  const edge = new Uint8Array(w * h);
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      const m = mag[i]!;
      if (m < threshold) continue;
      // Compare with the neighbours along the gradient direction.
      const ax = Math.abs(gx[i]!);
      const ay = Math.abs(gy[i]!);
      let o: number;
      if (ax > 2.414 * ay) o = 1;
      else if (ay > 2.414 * ax) o = w;
      else o = gx[i]! * gy[i]! > 0 ? w + 1 : w - 1;
      if (m >= mag[i - o]! && m > mag[i + o]!) edge[i] = 1;
    }
  }
  return { width: w, height: h, gx, gy, mag, edge, threshold };
}

const THETA_BINS = 180;

/**
 * Strongest straight lines through the edge pixels. Each pixel votes only for
 * orientations within a few degrees of its gradient's, which keeps the
 * accumulator clean.
 */
export function houghLines(g: Gradient, maxLines = 16, minVotes = 20): HoughLine[] {
  const { width: w, height: h } = g;
  const diag = Math.ceil(Math.hypot(w, h));
  const rhoBins = 2 * diag + 1;
  const acc = new Uint16Array(THETA_BINS * rhoBins);
  const cos = new Float32Array(THETA_BINS);
  const sin = new Float32Array(THETA_BINS);
  for (let t = 0; t < THETA_BINS; t++) {
    cos[t] = Math.cos((t * Math.PI) / THETA_BINS);
    sin[t] = Math.sin((t * Math.PI) / THETA_BINS);
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!g.edge[i]) continue;
      let a = Math.atan2(g.gy[i]!, g.gx[i]!);
      if (a < 0) a += Math.PI;
      const t0 = Math.round((a * THETA_BINS) / Math.PI);
      for (let dt = -3; dt <= 3; dt++) {
        let t = t0 + dt;
        if (t < 0) t += THETA_BINS;
        if (t >= THETA_BINS) t -= THETA_BINS;
        const rho = Math.round(x * cos[t]! + y * sin[t]!) + diag;
        acc[t * rhoBins + rho]!++;
      }
    }
  }

  // Local maxima, strongest first, suppressing near-duplicates.
  const peaks: HoughLine[] = [];
  for (let t = 0; t < THETA_BINS; t++) {
    for (let r = 1; r < rhoBins - 1; r++) {
      const v = acc[t * rhoBins + r]!;
      if (v < minVotes) continue;
      let isMax = true;
      for (let dt = -2; dt <= 2 && isMax; dt++) {
        let tt = t + dt;
        let rr = r;
        if (tt < 0) {
          tt += THETA_BINS;
          rr = 2 * diag - r;
        } else if (tt >= THETA_BINS) {
          tt -= THETA_BINS;
          rr = 2 * diag - r;
        }
        for (let dr = -2; dr <= 2; dr++) {
          if (dt === 0 && dr === 0) continue;
          const q = rr + dr;
          if (q < 0 || q >= rhoBins) continue;
          const u = acc[tt * rhoBins + q]!;
          // Ties go to the earlier bin.
          if (u > v || (u === v && (dt < 0 || (dt === 0 && dr < 0)))) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) peaks.push({ theta: (t * Math.PI) / THETA_BINS, rho: r - diag, votes: v });
    }
  }
  peaks.sort((p, q) => q.votes - p.votes);
  const out: HoughLine[] = [];
  for (const p of peaks) {
    if (out.some((q) => sameLine(p, q, w, h))) continue;
    out.push(p);
    if (out.length >= maxLines) break;
  }
  return out;
}

/** Lines within 4° of each other passing within 4 px at the image centre. */
function sameLine(a: HoughLine, b: HoughLine, w: number, h: number): boolean {
  const dt = Math.abs(a.theta - b.theta);
  // Lines near θ = 0 and θ = π are the same orientation with ρ negated.
  const flipped = dt > Math.PI / 2;
  if ((flipped ? Math.PI - dt : dt) > (4 * Math.PI) / 180) return false;
  const dist = (l: HoughLine) => (w / 2) * Math.cos(l.theta) + (h / 2) * Math.sin(l.theta) - l.rho;
  return Math.abs(dist(a) - (flipped ? -dist(b) : dist(b))) < 4;
}

function toLine(l: HoughLine): { c: Pt; d: Pt } {
  const nx = Math.cos(l.theta);
  const ny = Math.sin(l.theta);
  return { c: [nx * l.rho, ny * l.rho], d: [-ny, nx] };
}

/** Angle between two lines, 0..π/2. */
function angleBetween(a: HoughLine, b: HoughLine): number {
  const d = Math.abs(a.theta - b.theta);
  return Math.min(d, Math.PI - d);
}

/**
 * Fraction of the side a→b backed by edge pixels whose gradient is roughly
 * perpendicular to it, times how consistent their polarity is.
 */
function sideSupport(g: Gradient, a: Pt, b: Pt): { support: number; polarity: number } {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(8, Math.min(60, Math.round(len / 2)));
  const nx = -(b[1] - a[1]) / len;
  const ny = (b[0] - a[0]) / len;
  let hits = 0;
  let pol = 0;
  for (let k = 0; k < n; k++) {
    const t = 0.06 + (0.88 * (k + 0.5)) / n;
    const px = a[0] + t * (b[0] - a[0]);
    const py = a[1] + t * (b[1] - a[1]);
    let best = 0;
    let bestSign = 0;
    for (const s of [-1.5, -0.75, 0, 0.75, 1.5]) {
      const x = Math.round(px + s * nx);
      const y = Math.round(py + s * ny);
      if (x < 1 || y < 1 || x >= g.width - 1 || y >= g.height - 1) continue;
      const i = y * g.width + x;
      const m = g.mag[i]!;
      if (m < g.threshold) continue;
      const along = (g.gx[i]! * nx + g.gy[i]! * ny) / m;
      if (Math.abs(along) < 0.9) continue;
      if (m > best) {
        best = m;
        bestSign = Math.sign(along);
      }
    }
    if (best > 0) {
      hits++;
      pol += bestSign;
    }
  }
  return { support: hits / n, polarity: hits > 0 ? pol / hits : 0 };
}

/** Edge support along the continuation of a→b past b (15% of its length). */
function beyond(g: Gradient, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  const start = Math.max(3, 0.03 * len) / len;
  const end = start + Math.max(6, 0.15 * len) / len;
  const p: Pt = [b[0] + start * dx, b[1] + start * dy];
  const q: Pt = [b[0] + end * dx, b[1] + end * dy];
  return sideSupport(g, p, q).support;
}

/**
 * Screen candidates from edges, best first. `minSide` is the shortest side
 * (pixels) a candidate may have.
 */
export function edgeCandidates(img: GrayImage, minSide = 0.08 * img.height): EdgeCandidate[] {
  const g = gradient(img);
  const lines = houghLines(g, 16, Math.max(12, Math.round(minSide * 0.6)));
  const { width: w, height: h } = img;
  const margin = 0.03 * Math.max(w, h);
  const maxFamilyAngle = (35 * Math.PI) / 180;

  // Pairs of roughly parallel lines far enough apart to be opposite sides.
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      if (angleBetween(lines[i]!, lines[j]!) > maxFamilyAngle) continue;
      pairs.push([i, j]);
    }
  }

  const out: EdgeCandidate[] = [];
  for (let p = 0; p < pairs.length; p++) {
    for (let q = p + 1; q < pairs.length; q++) {
      const [a, b] = pairs[p]!;
      const [c, d] = pairs[q]!;
      if (a === c || a === d || b === c || b === d) continue;
      const la = lines[a]!;
      const lc = lines[c]!;
      if (angleBetween(la, lc) < (45 * Math.PI) / 180) continue;
      const corners: Pt[] = [];
      for (const [u, v] of [
        [a, c],
        [a, d],
        [b, c],
        [b, d],
      ] as const) {
        const x = intersectLines(toLine(lines[u]!), toLine(lines[v]!));
        if (!x) break;
        if (x[0] < -margin || x[1] < -margin || x[0] > w + margin || x[1] > h + margin) break;
        corners.push(x);
      }
      if (corners.length !== 4) continue;
      const quad = orderCorners(corners);
      if (!isConvex(quad)) continue;
      const sides = quad.map((pt, i) => {
        const nx = quad[(i + 1) % 4]!;
        return Math.hypot(nx[0] - pt[0], nx[1] - pt[1]);
      });
      if (Math.min(...sides) < minSide) continue;
      if (signedArea(quad) <= 0) continue;

      const s = quad.map((pt, i) => sideSupport(g, pt, quad[(i + 1) % 4]!));
      // Mixed polarity is only half penalized: a thin bezel is a dark line
      // between two opposite steps rather than a single step.
      // A screen's sides stop at its corners. A side whose edge carries on
      // past a corner is probably a longer line (a desk edge, a door frame)
      // that only happens to cross the other sides.
      const scores = s.map((x, i) => {
        const a = quad[i]!;
        const b = quad[(i + 1) % 4]!;
        const ext = Math.max(beyond(g, a, b), beyond(g, b, a));
        return x.support * (0.5 + 0.5 * Math.abs(x.polarity)) * (1 - 0.6 * ext);
      });
      const minScore = Math.min(...scores);
      if (minScore < 0.4) continue;
      const mean = scores.reduce((x, y) => x + y, 0) / 4;
      out.push({ quad, confidence: Math.sqrt(minScore * mean) });
    }
  }
  out.sort((x, y) => y.confidence - x.confidence);
  return out;
}
