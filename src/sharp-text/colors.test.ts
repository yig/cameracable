import { describe, expect, it } from 'vitest';
import { inkColors, inkCoverage, type Pixels } from './colors';

/** A w×h image of `bg` with a block of `ink` (anti-aliased edge column). */
function image(w: number, h: number, bg: number[], ink: number[]): Pixels {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = x >= 4 && x < 7 && y >= 2 && y < 8 ? 1 : x === 7 && y >= 2 && y < 8 ? 0.5 : 0;
      for (let c = 0; c < 3; c++)
        rgba[(y * w + x) * 4 + c] = Math.round(bg[c]! + t * (ink[c]! - bg[c]!));
      rgba[(y * w + x) * 4 + 3] = 255;
    }
  }
  return { width: w, height: h, rgba };
}

describe('inkColors', () => {
  it('finds dark text on a light background', () => {
    const img = image(20, 10, [240, 238, 230], [20, 30, 120]);
    const c = inkColors(img, { x0: 0, y0: 0, x1: 20, y1: 10 })!;
    expect(c.background).toEqual([240, 238, 230]);
    expect(c.ink).toEqual([20, 30, 120]);
    expect(c.contrast).toBeGreaterThan(0.6);
    expect(c.backgroundNoise).toBeLessThan(0.01);
  });

  it('finds light text on a dark background', () => {
    const img = image(20, 10, [10, 10, 30], [250, 250, 250]);
    const c = inkColors(img, { x0: 0, y0: 0, x1: 20, y1: 10 })!;
    expect(c.background).toEqual([10, 10, 30]);
    expect(c.ink).toEqual([250, 250, 250]);
  });

  it('handles a line with hundreds of thousands of pixels', () => {
    const img = image(600, 300, [255, 255, 255], [0, 0, 0]);
    const c = inkColors(img, { x0: 0, y0: 0, x1: 600, y1: 300 })!;
    expect(c.ink).toEqual([0, 0, 0]);
  });

  it('gives up on a flat patch', () => {
    const img = image(20, 10, [100, 100, 100], [100, 100, 100]);
    expect(inkColors(img, { x0: 0, y0: 0, x1: 20, y1: 10 })).toBeNull();
  });
});

describe('inkCoverage', () => {
  it('is 1 on ink, 0 on background and in between on blends', () => {
    const img = image(20, 10, [255, 255, 255], [0, 0, 0]);
    const rect = { x0: 0, y0: 0, x1: 20, y1: 10 };
    const m = inkCoverage(img, rect, inkColors(img, rect)!);
    expect(m[5 * 20 + 5]).toBeCloseTo(1);
    expect(m[5 * 20 + 15]).toBeCloseTo(0);
    expect(m[5 * 20 + 7]).toBeCloseTo(0.5, 1);
  });
});
