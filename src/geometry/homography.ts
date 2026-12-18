/**
 * 3×3 homographies, row-major: [h0 h1 h2; h3 h4 h5; h6 h7 h8].
 * A point (x, y) maps to ((h0x + h1y + h2) / w, (h3x + h4y + h5) / w)
 * with w = h6x + h7y + h8.
 */

export type Point = readonly [number, number];
/** Corners in TL, TR, BR, BL order. */
export type Quad = readonly [Point, Point, Point, Point];
export type Mat3 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
export const UNIT_SQUARE: Quad = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

/**
 * Homography mapping the unit square onto `quad`: (0,0)→TL, (1,0)→TR,
 * (1,1)→BR, (0,1)→BL. Closed form (Heckbert 1989). Returns null if the quad
 * is degenerate (three corners collinear).
 */
export function squareToQuad(quad: Quad): Mat3 | null {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = quad;
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;

  if (Math.abs(sx) < 1e-12 && Math.abs(sy) < 1e-12) {
    // Parallelogram: affine.
    const m: Mat3 = [x1 - x0, x3 - x0, x0, y1 - y0, y3 - y0, y0, 0, 0, 1];
    return Math.abs(det(m)) < 1e-12 ? null : m;
  }

  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const d = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(d) < 1e-12) return null;
  const g = (sx * dy2 - dx2 * sy) / d;
  const h = (dx1 * sy - sx * dy1) / d;
  const m: Mat3 = [
    x1 - x0 + g * x1,
    x3 - x0 + h * x3,
    x0,
    y1 - y0 + g * y1,
    y3 - y0 + h * y3,
    y0,
    g,
    h,
    1,
  ];
  return Math.abs(det(m)) < 1e-12 ? null : m;
}

/** Homography mapping quad `from` onto quad `to`, corner for corner. */
export function quadToQuad(from: Quad, to: Quad): Mat3 | null {
  const a = squareToQuad(from);
  const b = squareToQuad(to);
  if (!a || !b) return null;
  const ai = invert(a);
  return ai ? normalize(multiply(b, ai)) : null;
}

export function apply(m: Mat3, [x, y]: Point): Point {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

export function multiply(a: Mat3, b: Mat3): Mat3 {
  const r = new Array<number>(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      r[i * 3 + j] = a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!;
    }
  }
  return r as unknown as Mat3;
}

export function det(m: Mat3): number {
  return (
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6])
  );
}

export function invert(m: Mat3): Mat3 | null {
  const d = det(m);
  if (Math.abs(d) < 1e-15) return null;
  const [a, b, c, e, f, g, h, i, k] = m;
  return [
    (f * k - g * i) / d,
    (c * i - b * k) / d,
    (b * g - c * f) / d,
    (g * h - e * k) / d,
    (a * k - c * h) / d,
    (c * e - a * g) / d,
    (e * i - f * h) / d,
    (b * h - a * i) / d,
    (a * f - b * e) / d,
  ];
}

/** Scale so the bottom-right entry is 1 (when it is not ~0). */
export function normalize(m: Mat3): Mat3 {
  const s = Math.abs(m[8]) > 1e-15 ? m[8] : 1;
  return m.map((v) => v / s) as unknown as Mat3;
}
