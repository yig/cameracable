import type { Point, Quad } from './homography';

const dist = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Convert a quad from normalized coordinates to pixels. */
export function toPixels(quad: Quad, width: number, height: number): Quad {
  return quad.map(([x, y]) => [x * width, y * height]) as unknown as Quad;
}

/** True if the quad is strictly convex with consistent (TL,TR,BR,BL) winding. */
export function isConvex(quad: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i]!;
    const b = quad[(i + 1) % 4]!;
    const c = quad[(i + 2) % 4]!;
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) < 1e-12) return false;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/**
 * Rough aspect ratio (width / height) of the rectangle a quad shows, from the
 * average lengths of opposite sides in pixels. Ignores perspective
 * foreshortening; issue #9 replaces this with a proper estimate.
 */
export function roughAspect(quadPx: Quad): number {
  const { width, height } = averageSides(quadPx);
  return height > 0 ? width / height : 1;
}

/** Average lengths of the top/bottom (width) and left/right (height) sides. */
export function averageSides(quad: Quad): { width: number; height: number } {
  const [tl, tr, br, bl] = quad;
  return {
    width: (dist(tl, tr) + dist(bl, br)) / 2,
    height: (dist(tl, bl) + dist(tr, br)) / 2,
  };
}

/** Parse "x0,y0,x1,y1,x2,y2,x3,y3" (normalized, TL,TR,BR,BL); null if invalid. */
export function parseQuad(text: string | null): Quad | null {
  if (!text) return null;
  const n = text.split(',').map(Number);
  if (n.length !== 8 || n.some((v) => !Number.isFinite(v))) return null;
  const q: Quad = [
    [n[0]!, n[1]!],
    [n[2]!, n[3]!],
    [n[4]!, n[5]!],
    [n[6]!, n[7]!],
  ];
  return isConvex(q) ? q : null;
}

/** Signed shoelace area; positive for TL→TR→BR→BL order (y pointing down). */
export function quadArea(quad: ReadonlyArray<Point>): number {
  let s = 0;
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i]!;
    const b = quad[(i + 1) % quad.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

/**
 * Order four corners as TL, TR, BR, BL: sort them around their centroid
 * (clockwise on screen), then start from the one nearest the top-left.
 */
export function orderCorners(pts: ReadonlyArray<Point>): Quad {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const cw = [...pts].sort(
    (a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx),
  );
  let start = 0;
  for (let i = 1; i < 4; i++) {
    if (cw[i]![0] + cw[i]![1] < cw[start]![0] + cw[start]![1]) start = i;
  }
  return [0, 1, 2, 3].map((k) => cw[(start + k) % 4]!) as unknown as Quad;
}
