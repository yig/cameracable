import type { Quad } from '../geometry/homography';
import { isConvex, orderCorners } from '../geometry/quad';
import { brightComponents, type Component } from './components';
import { boxBlur, histogram, otsuThreshold, sumInPolygon, type GrayImage } from './image';
import { edgeCandidates, type EdgeCandidate } from './edges';
import { refineQuad } from './refine';
import {
  convexHull,
  distToSegment,
  fitLine,
  intersectLines,
  maxAreaQuad,
  perimeter,
  signedArea,
  simplifyClosed,
  type Pt,
} from './polygon';

export interface Candidate {
  /** Corners in detection-image pixels, TL TR BR BL. */
  quad: Quad;
  score: number;
  /** How screen-like this candidate is on its own, 0..1. */
  confidence: number;
  threshold: number;
}

export interface Detection {
  /** Best screen, normalized coordinates, or null when nothing qualifies. */
  quad: Quad | null;
  confidence: number;
  /** All scored candidates (normalized), best first, for the debug overlay. */
  candidates: Candidate[];
}

export interface DetectOptions {
  /** Previous result (normalized); nearby candidates get a bonus. */
  previous?: Quad | null;
  /** Candidates below this confidence are not reported as the screen. */
  minConfidence?: number;
}

const MAX_COMPONENTS_PER_THRESHOLD = 4;

/** Brightness results below this confidence also try the edge detector. */
const EDGE_FALLBACK_BELOW = 0.6;

/**
 * The edge detector's pick: among the candidates nearly as well supported as
 * the best, the largest (a screen's outline encloses the rectangles of its
 * content), with the same size, border and continuity terms as brightness
 * candidates. Edge evidence alone is trusted a little less.
 */
function bestEdgeCandidate(
  img: GrayImage,
  sharp: GrayImage,
  previous: Quad | null,
): Candidate | null {
  const all = edgeCandidates(img).filter((c) => anglesReasonable(c.quad));
  const top = all[0]?.confidence ?? 0;
  let pick: EdgeCandidate | null = null;
  for (const c of all) {
    if (c.confidence < 0.9 * top) break;
    if (!pick || signedArea(c.quad) > signedArea(pick.quad)) pick = c;
  }
  if (!pick) return null;
  const confidence = 0.9 * pick.confidence * sizeAndBorder(img, pick.quad);
  if (!(confidence > 0)) return null;
  // Hough lines are quantized to 1° and 1 px; fit the sides properly.
  const fitted = refineQuad(sharp, pick.quad, {
    samplesPerSide: 24,
    searchInner: 4,
    searchOuter: 4,
    maxShift: 6,
  });
  const quad = fitted ? fitted.quad : pick.quad;
  return {
    quad,
    confidence,
    score: confidence * continuity(img, quad, previous),
    threshold: 0,
  };
}

/**
 * Find the screen: the most rectangular region that is clearly brighter than
 * its surroundings. Pure function of a grayscale frame (typically ~480 px
 * wide), so it runs in a worker and in unit tests alike.
 */
export function detectScreen(gray: GrayImage, options: DetectOptions = {}): Detection {
  const { width: w, height: h } = gray;
  const blurred = boxBlur(gray, 1);
  const otsu = otsuThreshold(histogram(blurred));
  // Several levels: Otsu splits screen from room in the common case; higher
  // levels separate a screen from a lit wall, lower ones keep dim UI chrome
  // (dark title bars, sidebars) attached to the screen region.
  const thresholds = [
    ...new Set([
      otsu,
      Math.round(otsu * 0.6 + 255 * 0.4),
      Math.round(otsu * 0.7),
      Math.round(otsu * 0.4),
    ]),
  ]
    .filter((t) => t > 8 && t < 250)
    .sort((a, b) => a - b);

  const prevPx = options.previous ? scaleQuad(options.previous, w, h) : null;
  const candidates: Candidate[] = [];
  for (const t of thresholds) {
    const comps = brightComponents(blurred, t, Math.max(16, w * h * 0.01))
      .sort((a, b) => b.area - a.area)
      .slice(0, MAX_COMPONENTS_PER_THRESHOLD);
    for (const comp of comps) {
      const c = evaluateComponent(blurred, comp, t, prevPx);
      if (c) candidates.push({ ...c, threshold: t });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const chosen = preferEnclosing(candidates);
  let best = chosen ? { ...chosen, quad: grow(gray, chosen.quad) } : undefined;
  // A dark screen or one against a bright surface leaves no clean bright
  // region; then look for the screen's outline in the edges instead.
  if (!chosen || chosen.confidence < EDGE_FALLBACK_BELOW) {
    const edge = bestEdgeCandidate(blurred, gray, prevPx);
    if (edge) candidates.push(edge);
    if (edge && (!chosen || edge.confidence > chosen.confidence)) best = edge;
  }
  const minConfidence = options.minConfidence ?? 0.35;
  const normalized = candidates.map((c) => ({ ...c, quad: scaleQuad(c.quad, 1 / w, 1 / h) }));
  return {
    quad: best && best.confidence >= minConfidence ? scaleQuad(best.quad, 1 / w, 1 / h) : null,
    confidence: best?.confidence ?? 0,
    candidates: normalized,
  };
}

function evaluateComponent(
  img: GrayImage,
  comp: Component,
  threshold: number,
  previous: Quad | null,
): Omit<Candidate, 'threshold'> | null {
  const hull = convexHull(comp.boundary);
  if (hull.length < 4) return null;
  const hullArea = signedArea(hull);

  // Reduce the hull to a handful of vertices, then pick the four that span
  // the most area: for a perspective rectangle these sit near the corners.
  let tol = Math.max(1, perimeter(hull) * 0.01);
  let simple = simplifyClosed(hull, tol);
  while (simple.length > 24) {
    tol *= 1.5;
    simple = simplifyClosed(hull, tol);
  }
  const rough = maxAreaQuad(simple);
  if (!rough) return null;
  const quad = orderCorners(refineCorners(rough, comp.boundary));
  if (!isConvex(quad) || !anglesReasonable(quad)) return null;

  const quadArea = signedArea(quad);
  if (quadArea <= 0) return null;

  // How well the region fills the quad (1 for a clean rectangle).
  const ratio = hullArea / quadArea;
  const rectScore = Math.pow(Math.min(ratio, 1 / ratio), 4);

  // Screens are brighter than what surrounds them.
  const contrastScore = clamp01((ringContrast(img, quad) - 8) / 56);

  const confidence = rectScore * contrastScore * sizeAndBorder(img, quad);
  if (!(confidence > 0)) return null;
  // Tie-break: the edge is located most accurately by a threshold halfway
  // between the brightness just inside and just outside it.
  const inner = meanBetween(img, expand(quad, 0.94), quad);
  const outer = meanBetween(img, quad, expand(quad, 1.06));
  const halfStep = Math.max(8, Math.abs(inner - outer) / 2);
  const mid = (inner + outer) / 2;
  const offMid = Number.isFinite(mid) ? Math.min(1, Math.abs(threshold - mid) / halfStep) : 1;
  const score = confidence * (1 - 0.05 * offMid) * continuity(img, quad, previous);
  return { quad, score, confidence };
}

/** Penalties for a tiny or whole-frame quad and for corners on the frame border. */
function sizeAndBorder(img: GrayImage, quad: Quad): number {
  const frac = signedArea(quad) / (img.width * img.height);
  const sizeScore = smoothstep(0.01, 0.06, frac) * (frac > 0.97 ? 0.3 : 1);
  // Corners on the frame border usually mean the screen is cut off.
  const borderHits = quad.filter(
    ([x, y]) => x < 1.5 || y < 1.5 || x > img.width - 1.5 || y > img.height - 1.5,
  ).length;
  return sizeScore * Math.pow(0.75, borderHits);
}

/** Score bonus (up to 1.5×) for staying close to the previous result. */
function continuity(img: GrayImage, quad: Quad, previous: Quad | null): number {
  if (!previous) return 1;
  const diag = Math.hypot(img.width, img.height);
  const d =
    quad.reduce((s, p, i) => s + Math.hypot(p[0] - previous[i]![0], p[1] - previous[i]![1]), 0) / 4;
  return 1 + 0.5 * Math.exp(-Math.pow(d / (0.02 * diag), 2));
}

/**
 * A dark title bar or sidebar can split a screen so that its bright part is a
 * clean rectangle on its own. When a good candidate lies inside a larger one
 * that scores nearly as well, the larger one is the screen.
 */
function preferEnclosing(sorted: Candidate[]): Candidate | undefined {
  let best = sorted[0];
  if (!best) return undefined;
  for (let changed = true; changed;) {
    changed = false;
    for (const c of sorted) {
      if (
        c !== best &&
        c.confidence >= 0.8 * best.confidence &&
        signedArea(c.quad) > 1.03 * signedArea(best.quad) &&
        best.quad.every((p) => insideConvex(expand(c.quad, 1.02 + 3 / meanRadius(c.quad)), p))
      ) {
        best = c;
        changed = true;
      }
    }
  }
  return best;
}

/**
 * Push each side outwards to the screen's real border. Dim parts of a
 * screen (a dark title bar, a phone's status and navigation bars) often fall
 * below every brightness threshold; an edge search reaching mostly outwards
 * (up to 15% of the screen's longer side) finds the border beyond them.
 */
function grow(img: GrayImage, quad: Quad): Quad {
  const size = Math.max(averageSide(quad, 0), averageSide(quad, 1));
  const r = refineQuad(img, quad, {
    samplesPerSide: 24,
    searchInner: 4,
    searchOuter: Math.max(4, 0.15 * size),
    maxShift: Math.max(6, 0.25 * size),
  });
  return r ? r.quad : quad;
}

/** Average length of the horizontal (0) or vertical (1) sides. */
function averageSide(q: Quad, which: 0 | 1): number {
  const d = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  return which === 0 ? (d(q[0], q[1]) + d(q[3], q[2])) / 2 : (d(q[0], q[3]) + d(q[1], q[2])) / 2;
}

/** Mean distance of the corners from their centroid. */
function meanRadius(quad: Quad): number {
  const cx = quad.reduce((s, p) => s + p[0], 0) / 4;
  const cy = quad.reduce((s, p) => s + p[1], 0) / 4;
  return Math.max(1, quad.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cy), 0) / 4);
}

function insideConvex(quad: Quad, p: Pt): boolean {
  for (let i = 0; i < 4; i++) {
    const a = quad[i]!;
    const b = quad[(i + 1) % 4]!;
    if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) < 0) return false;
  }
  return true;
}

/**
 * Replace each rough corner by the intersection of lines fitted to the region
 * boundary along the adjacent sides. Recovers the virtual corner of screens
 * with rounded corners and averages out pixel noise.
 */
function refineCorners(rough: readonly Pt[], boundary: ReadonlyArray<Pt>): Pt[] {
  const n = rough.length;
  const cx = rough.reduce((s, p) => s + p[0], 0) / n;
  const cy = rough.reduce((s, p) => s + p[1], 0) / n;
  const lines = rough.map((a, i) => {
    const b = rough[(i + 1) % n]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const tol = 1.5 + 0.02 * len;
    const dx = (b[0] - a[0]) / len;
    const dy = (b[1] - a[1]) / len;
    const pts = boundary.filter((p) => {
      const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len;
      return t > 0.15 && t < 0.85 && distToSegment(p, a, b) < tol;
    });
    const line = pts.length >= 5 ? fitLine(pts) : { c: a, d: [dx, dy] as Pt };
    if (!line) return null;
    // Boundary samples are pixel centres just inside the edge: move the line
    // half a pixel outwards (away from the quad's centre).
    let nx = -line.d[1];
    let ny = line.d[0];
    if ((line.c[0] - cx) * nx + (line.c[1] - cy) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    return { c: [line.c[0] + 0.5 * nx, line.c[1] + 0.5 * ny] as Pt, d: line.d, len };
  });

  return rough.map((corner, i) => {
    const prev = lines[(i + n - 1) % n];
    const next = lines[i];
    if (!prev || !next) return corner;
    const p = intersectLines(prev, next);
    if (!p) return corner;
    // Guard against near-parallel fits running away.
    const limit = 0.15 * Math.min(prev.len, next.len);
    return Math.hypot(p[0] - corner[0], p[1] - corner[1]) < limit ? p : corner;
  });
}

function anglesReasonable(quad: Quad): boolean {
  for (let i = 0; i < 4; i++) {
    const p = quad[(i + 3) % 4]!;
    const c = quad[i]!;
    const n = quad[(i + 1) % 4]!;
    const a1 = Math.atan2(p[1] - c[1], p[0] - c[0]);
    const a2 = Math.atan2(n[1] - c[1], n[0] - c[0]);
    let ang = Math.abs(a1 - a2) * (180 / Math.PI);
    if (ang > 180) ang = 360 - ang;
    if (ang < 35 || ang > 145) return false;
  }
  return true;
}

/** Mean brightness between two nested quads (inner excluded). */
function meanBetween(img: GrayImage, inner: Quad, outer: Quad): number {
  const a = sumInPolygon(img, inner);
  const b = sumInPolygon(img, outer);
  const n = b.count - a.count;
  return n > 0 ? (b.sum - a.sum) / n : NaN;
}

/** Mean brightness inside the quad minus the mean in a ring just outside it. */
function ringContrast(img: GrayImage, quad: Quad): number {
  const inner = sumInPolygon(img, quad);
  const outer = sumInPolygon(img, expand(quad, 1.12));
  const ringCount = outer.count - inner.count;
  if (inner.count === 0 || ringCount < 8) return 0;
  return inner.sum / inner.count - (outer.sum - inner.sum) / ringCount;
}

function expand(quad: Quad, factor: number): Quad {
  const cx = quad.reduce((s, p) => s + p[0], 0) / 4;
  const cy = quad.reduce((s, p) => s + p[1], 0) / 4;
  return quad.map(([x, y]) => [cx + (x - cx) * factor, cy + (y - cy) * factor]) as unknown as Quad;
}

function scaleQuad(q: Quad, sx: number, sy: number): Quad {
  return q.map(([x, y]) => [x * sx, y * sy]) as unknown as Quad;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}
