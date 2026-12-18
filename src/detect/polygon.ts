export type Pt = readonly [number, number];

const cross = (o: Pt, a: Pt, b: Pt): number =>
  (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/**
 * Convex hull (Andrew's monotone chain). With y pointing down, the result
 * runs clockwise on screen, i.e. positive shoelace area (TL→TR→BR→BL order).
 */
export function convexHull(points: ReadonlyArray<Pt>): Pt[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const lower: Pt[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  // Counter-clockwise in y-up terms is clockwise on a y-down screen.
  return lower.concat(upper);
}

/** Signed shoelace area; positive for TL→TR→BR→BL order in image coordinates. */
export function signedArea(poly: ReadonlyArray<Pt>): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

export function perimeter(poly: ReadonlyArray<Pt>): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    s += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return s;
}

function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t =
    len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** Douglas–Peucker simplification of an open polyline. */
function simplifyOpen(pts: Pt[], tol: number): Pt[] {
  if (pts.length <= 2) return pts;
  let maxD = -1;
  let idx = 0;
  const a = pts[0]!;
  const b = pts[pts.length - 1]!;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = distToSegment(pts[i]!, a, b);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD <= tol) return [a, b];
  const left = simplifyOpen(pts.slice(0, idx + 1), tol);
  const right = simplifyOpen(pts.slice(idx), tol);
  return left.slice(0, -1).concat(right);
}

/** Douglas–Peucker simplification of a closed polygon. */
export function simplifyClosed(poly: ReadonlyArray<Pt>, tol: number): Pt[] {
  if (poly.length <= 4) return [...poly];
  // Split at the vertex farthest from vertex 0 so both halves are open chains.
  let far = 0;
  let farD = -1;
  for (let i = 1; i < poly.length; i++) {
    const d = Math.hypot(poly[i]![0] - poly[0]![0], poly[i]![1] - poly[0]![1]);
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const first = simplifyOpen(poly.slice(0, far + 1), tol);
  const second = simplifyOpen([...poly.slice(far), poly[0]!], tol);
  return first.slice(0, -1).concat(second.slice(0, -1));
}

/**
 * The four vertices of a convex polygon that enclose the largest area
 * (brute force; call on a simplified polygon with few vertices).
 * Returned in the polygon's order.
 */
export function maxAreaQuad(poly: ReadonlyArray<Pt>): [Pt, Pt, Pt, Pt] | null {
  const n = poly.length;
  if (n < 4) return null;
  let best = -1;
  let bi = [0, 1, 2, 3];
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      for (let c = b + 1; c < n; c++) {
        for (let d = c + 1; d < n; d++) {
          const area = Math.abs(signedArea([poly[a]!, poly[b]!, poly[c]!, poly[d]!]));
          if (area > best) {
            best = area;
            bi = [a, b, c, d];
          }
        }
      }
    }
  }
  return bi.map((i) => poly[i]!) as [Pt, Pt, Pt, Pt];
}

/** Total-least-squares line through points: centroid and unit direction. */
export function fitLine(points: ReadonlyArray<Pt>): { c: Pt; d: Pt } | null {
  const n = points.length;
  if (n < 2) return null;
  let mx = 0;
  let my = 0;
  for (const [x, y] of points) {
    mx += x;
    my += y;
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const [x, y] of points) {
    const dx = x - mx;
    const dy = y - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { c: [mx, my], d: [Math.cos(angle), Math.sin(angle)] };
}

/** Intersection of two lines given as point + direction, or null if parallel. */
export function intersectLines(l1: { c: Pt; d: Pt }, l2: { c: Pt; d: Pt }): Pt | null {
  const den = l1.d[0] * l2.d[1] - l1.d[1] * l2.d[0];
  if (Math.abs(den) < 1e-9) return null;
  const t = ((l2.c[0] - l1.c[0]) * l2.d[1] - (l2.c[1] - l1.c[1]) * l2.d[0]) / den;
  return [l1.c[0] + t * l1.d[0], l1.c[1] + t * l1.d[1]];
}

export { distToSegment };
