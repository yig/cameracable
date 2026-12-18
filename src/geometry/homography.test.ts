import { describe, expect, it } from 'vitest';
import {
  IDENTITY,
  UNIT_SQUARE,
  apply,
  invert,
  multiply,
  quadToQuad,
  squareToQuad,
  type Mat3,
  type Point,
  type Quad,
} from './homography';

const close = (a: Point, b: Point) => {
  expect(a[0]).toBeCloseTo(b[0], 9);
  expect(a[1]).toBeCloseTo(b[1], 9);
};

const perspective: Quad = [
  [0.12, 0.2],
  [0.81, 0.08],
  [0.93, 0.88],
  [0.05, 0.71],
];

describe('squareToQuad', () => {
  it('maps the unit square corners onto the quad corners', () => {
    const h = squareToQuad(perspective)!;
    UNIT_SQUARE.forEach((p, i) => close(apply(h, p), perspective[i]!));
  });

  it('handles parallelograms (affine case)', () => {
    const para: Quad = [
      [0.1, 0.1],
      [0.6, 0.2],
      [0.7, 0.7],
      [0.2, 0.6],
    ];
    const h = squareToQuad(para)!;
    expect(h[6]).toBe(0);
    expect(h[7]).toBe(0);
    UNIT_SQUARE.forEach((p, i) => close(apply(h, p), para[i]!));
  });

  it('is the identity for the unit square', () => {
    squareToQuad(UNIT_SQUARE)!.forEach((v, i) => expect(v).toBeCloseTo(IDENTITY[i]!, 12));
  });

  it('maps the square center to the intersection of the diagonals', () => {
    const h = squareToQuad(perspective)!;
    const [a, b, c, d] = perspective;
    // Intersect lines a–c and b–d.
    const den = (a[0] - c[0]) * (b[1] - d[1]) - (a[1] - c[1]) * (b[0] - d[0]);
    const t = ((a[0] - b[0]) * (b[1] - d[1]) - (a[1] - b[1]) * (b[0] - d[0])) / den;
    close(apply(h, [0.5, 0.5]), [a[0] + t * (c[0] - a[0]), a[1] + t * (c[1] - a[1])]);
  });

  it('rejects degenerate quads', () => {
    const line: Quad = [
      [0, 0],
      [0.5, 0],
      [1, 0],
      [0.2, 0],
    ];
    expect(squareToQuad(line)).toBeNull();
  });
});

describe('invert and multiply', () => {
  it('round-trips points through the inverse', () => {
    const h = squareToQuad(perspective)!;
    const hi = invert(h)!;
    for (const p of [
      [0.3, 0.7],
      [0.9, 0.1],
    ] as Point[]) {
      close(apply(hi, apply(h, p)), p);
    }
    multiply(h, hi).forEach((v, i) => expect(v).toBeCloseTo(IDENTITY[i]!, 9));
  });

  it('returns null for a singular matrix', () => {
    const singular: Mat3 = [1, 2, 3, 2, 4, 6, 0, 0, 1];
    expect(invert(singular)).toBeNull();
  });
});

describe('quadToQuad', () => {
  it('maps each corner of one quad onto the other', () => {
    const to: Quad = [
      [10, 20],
      [300, 25],
      [310, 200],
      [5, 210],
    ];
    const h = quadToQuad(perspective, to)!;
    perspective.forEach((p, i) => {
      const q = apply(h, p);
      expect(q[0]).toBeCloseTo(to[i]![0], 6);
      expect(q[1]).toBeCloseTo(to[i]![1], 6);
    });
  });
});
