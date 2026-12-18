import type { Quad } from '../geometry/homography';
import { isConvex } from '../geometry/quad';
import type { GrayImage } from './image';
import { intersectLines, type Pt } from './polygon';

export interface RefineOptions {
  /** Edge points sampled per side. */
  samplesPerSide: number;
  /** Half-length of each profile across the edge, in pixels. */
  searchRadius: number;
  /** Corners may move at most this far (pixels) from the coarse estimate. */
  maxShift: number;
}

export interface Refinement {
  quad: Quad;
  /** RMS distance of edge points from their fitted lines, in pixels. */
  residual: number;
  /** Edge points used per side after outlier rejection. */
  support: [number, number, number, number];
}

interface Line {
  c: Pt;
  d: Pt;
}

/**
 * Refine coarse corners (pixels, TL TR BR BL) to sub-pixel accuracy: locate
 * the screen edge along many short profiles across each side, fit a robust
 * line per side, and intersect neighbouring lines. Returns null if a side has
 * too little edge support or the result moves too far.
 */
export function refineQuad(
  img: GrayImage,
  coarse: Quad,
  options: Partial<RefineOptions> = {},
): Refinement | null {
  const diag = Math.hypot(img.width, img.height);
  const o: RefineOptions = {
    samplesPerSide: 40,
    searchRadius: Math.max(6, diag * 0.012),
    maxShift: Math.max(10, diag * 0.03),
    ...options,
  };
  const cx = coarse.reduce((s, p) => s + p[0], 0) / 4;
  const cy = coarse.reduce((s, p) => s + p[1], 0) / 4;

  const lines: Line[] = [];
  const support: number[] = [];
  let sqSum = 0;
  let sqCount = 0;
  for (let i = 0; i < 4; i++) {
    const a = coarse[i]!;
    const b = coarse[(i + 1) % 4]!;
    const pts = edgePoints(img, a, b, [cx, cy], o);
    const fit = robustLine(pts);
    if (!fit) return null;
    lines.push(fit.line);
    support.push(fit.inliers.length);
    for (const p of fit.inliers) {
      sqSum += distToLine(p, fit.line) ** 2;
      sqCount++;
    }
  }

  const quad: Pt[] = [];
  for (let i = 0; i < 4; i++) {
    const p = intersectLines(lines[(i + 3) % 4]!, lines[i]!);
    if (!p) return null;
    const c = coarse[i]!;
    if (Math.hypot(p[0] - c[0], p[1] - c[1]) > o.maxShift) return null;
    quad.push(p);
  }
  const q = quad as unknown as Quad;
  if (!isConvex(q)) return null;
  return {
    quad: q,
    residual: Math.sqrt(sqSum / Math.max(1, sqCount)),
    support: support as [number, number, number, number],
  };
}

/**
 * Sub-pixel edge locations along side a→b: for each sample, the outermost
 * strong brightness step across the side (parabola-fitted gradient peak),
 * of the polarity that dominates along the side, so content edges inside
 * the screen are not mistaken for its border.
 */
function edgePoints(img: GrayImage, a: Pt, b: Pt, centre: Pt, o: RefineOptions): Pt[] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 4) return [];
  const dx = (b[0] - a[0]) / len;
  const dy = (b[1] - a[1]) / len;
  // Normal pointing outwards (away from the quad's centre).
  let nx = -dy;
  let ny = dx;
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  if ((mx - centre[0]) * nx + (my - centre[1]) * ny < 0) {
    nx = -nx;
    ny = -ny;
  }

  const step = 0.5;
  const n = Math.round((2 * o.searchRadius) / step) + 1;
  const profile = new Float32Array(n);
  const grad = new Float32Array(n);
  // Per sample: the outermost strong step of each sign. Inner edges of the
  // same sign (e.g. where a title bar meets the slide) can be stronger than
  // the border itself, but the border is always the last step before the room.
  const found: Array<{ pos: Pt | null; neg: Pt | null; posMax: number; negMax: number }> = [];
  for (let k = 0; k < o.samplesPerSide; k++) {
    const t = 0.08 + (0.84 * (k + 0.5)) / o.samplesPerSide;
    const px = a[0] + t * (b[0] - a[0]);
    const py = a[1] + t * (b[1] - a[1]);
    for (let j = 0; j < n; j++) {
      const s = -o.searchRadius + j * step;
      profile[j] = bilinear(img, px + s * nx, py + s * ny);
    }
    let posMax = 0;
    let negMax = 0;
    for (let j = 1; j < n - 1; j++) {
      grad[j] = profile[j + 1]! - profile[j - 1]!;
      posMax = Math.max(posMax, grad[j]!);
      negMax = Math.max(negMax, -grad[j]!);
    }
    const locate = (sign: number, max: number): Pt | null => {
      if (max < 6) return null;
      // Scan from the outside in for the first local extremum ≥ 20% of the max.
      for (let j = n - 3; j >= 2; j--) {
        const g = sign * grad[j]!;
        if (g >= Math.max(6, 0.2 * max) && g >= sign * grad[j - 1]! && g >= sign * grad[j + 1]!) {
          const g0 = sign * grad[j - 1]!;
          const g2 = sign * grad[j + 1]!;
          const den = g0 - 2 * g + g2;
          const offset = den !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (g0 - g2)) / den)) : 0;
          const s = -o.searchRadius + (j + offset) * step;
          return [px + s * nx, py + s * ny];
        }
      }
      return null;
    };
    found.push({ pos: locate(1, posMax), neg: locate(-1, negMax), posMax, negMax });
  }
  // The border's polarity is the one that dominates along this side.
  const posVotes = found.filter((f) => f.posMax > f.negMax).length;
  const usePos = posVotes * 2 >= found.length;
  return found.map((f) => (usePos ? f.pos : f.neg)).filter((p): p is Pt => p !== null);
}

/** Line fit that drops outliers (beyond 2.5× the median residual) and refits. */
function robustLine(points: Pt[]): { line: Line; inliers: Pt[] } | null {
  let pts = points;
  let line: Line | null = null;
  for (let iter = 0; iter < 3; iter++) {
    if (pts.length < 6) return null;
    line = tls(pts);
    const res = pts.map((p) => distToLine(p, line!));
    const sorted = [...res].sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    const limit = Math.max(0.35, 2.5 * median);
    const next = pts.filter((_, i) => res[i]! <= limit);
    if (next.length === pts.length) break;
    pts = next;
  }
  if (!line || pts.length < 6) return null;
  return { line: tls(pts), inliers: pts };
}

function tls(points: Pt[]): Line {
  let mx = 0;
  let my = 0;
  for (const [x, y] of points) {
    mx += x;
    my += y;
  }
  mx /= points.length;
  my /= points.length;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const [x, y] of points) {
    sxx += (x - mx) ** 2;
    sxy += (x - mx) * (y - my);
    syy += (y - my) ** 2;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { c: [mx, my], d: [Math.cos(angle), Math.sin(angle)] };
}

function distToLine(p: Pt, l: Line): number {
  return Math.abs((p[0] - l.c[0]) * l.d[1] - (p[1] - l.c[1]) * l.d[0]);
}

/** Bilinear sample at pixel-centre coordinates (pixel i covers [i, i+1)). */
export function bilinear(img: GrayImage, x: number, y: number): number {
  const fx = Math.min(img.width - 1, Math.max(0, x - 0.5));
  const fy = Math.min(img.height - 1, Math.max(0, y - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(img.width - 1, x0 + 1);
  const y1 = Math.min(img.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const d = img.data;
  const w = img.width;
  const top = d[y0 * w + x0]! * (1 - tx) + d[y0 * w + x1]! * tx;
  const bot = d[y1 * w + x0]! * (1 - tx) + d[y1 * w + x1]! * tx;
  return top * (1 - ty) + bot * ty;
}
