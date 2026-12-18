import { describe, expect, it } from 'vitest';
import type { Quad } from '../geometry/homography';
import { boxBlur } from './image';
import { refineQuad } from './refine';
import { cornerError, renderScene, rng } from './synthetic';

const W = 960;
const H = 540;
const truth: Quad = [
  [160.3, 101.7],
  [760.6, 60.2],
  [820.4, 460.9],
  [120.8, 420.5],
];

function perturb(q: Quad, amount: number, seed: number): Quad {
  const r = rng(seed);
  return q.map(([x, y]) => [
    x + (r() - 0.5) * 2 * amount,
    y + (r() - 0.5) * 2 * amount,
  ]) as unknown as Quad;
}

describe('refineQuad', () => {
  it('pulls corners that are a few pixels off onto the true corners', () => {
    const img = boxBlur(renderScene({ width: W, height: H, screen: truth, noise: 3 }), 1);
    for (const seed of [1, 2, 3]) {
      const coarse = perturb(truth, 4, seed);
      const r = refineQuad(img, coarse)!;
      expect(r).not.toBeNull();
      expect(cornerError(r.quad, truth)).toBeLessThan(0.3);
      expect(r.residual).toBeLessThan(0.5);
    }
  });

  it('ignores content edges inside the screen', () => {
    const img = renderScene({
      width: W,
      height: H,
      screen: truth,
      // Dark bands just inside each side: strong edges of the wrong sign.
      content: [
        [0.02, 0.02, 0.98, 0.06],
        [0.02, 0.94, 0.98, 0.98],
        [0.02, 0.1, 0.05, 0.9],
        [0.95, 0.1, 0.98, 0.9],
      ],
    });
    const r = refineQuad(img, perturb(truth, 3, 7))!;
    expect(cornerError(r.quad, truth)).toBeLessThan(0.4);
  });

  it('locks onto the screen border, not a stronger edge of a title bar', () => {
    // Mid-gray title bar along the top: a weak step at the border, a strong
    // step of the same sign where the bar meets the white slide.
    const img = renderScene({
      width: W,
      height: H,
      screen: truth,
      content: [[0, 0, 1, 0.025]],
      contentLevel: 70,
    });
    const r = refineQuad(img, perturb(truth, 3, 11))!;
    expect(cornerError(r.quad, truth)).toBeLessThan(0.4);
  });

  it('finds the true corners of a rounded screen', () => {
    const img = renderScene({ width: W, height: H, screen: truth, cornerRadius: 0.06 });
    const r = refineQuad(img, perturb(truth, 3, 9))!;
    expect(cornerError(r.quad, truth)).toBeLessThan(0.5);
  });

  it('gives up when there is no edge to find', () => {
    const flat = renderScene({
      width: W,
      height: H,
      screen: [
        [-900, -900],
        [-800, -900],
        [-800, -800],
        [-900, -800],
      ],
    });
    expect(refineQuad(flat, truth)).toBeNull();
  });
});
