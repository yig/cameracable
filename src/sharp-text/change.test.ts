import { describe, expect, it } from 'vitest';
import { CONTENT_CHANGE, ChangeWatcher, thumbDifference, type Thumb } from './change';

const W = 128;
const H = 72;

/** Deterministic noise in 0..1. */
const noise = (i: number) => {
  const s = Math.sin(i * 127.1) * 43758.5453;
  return s - Math.floor(s);
};

/** A white slide with seven lines of grey "text"; `seeds[k]` is line k's text (0: none). */
function slide(seeds: number[], exposure = 1, jitter = 0): Thumb {
  const rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let v = 240;
      const k = Math.floor((y - 8) / 8);
      const seed = seeds[k] ?? 0;
      // Lines are 3 pixels high; ink covers a varying part of each pixel.
      if (seed && (y - 8) % 8 < 3 && x > 10 && x < 90) {
        v = 240 - 150 * noise(seed * 1000 + Math.floor(x / 2));
      }
      v = v * exposure + jitter * (noise(y * W + x + 7) - 0.5);
      rgba.fill(Math.max(0, Math.min(255, Math.round(v))), 4 * (y * W + x), 4 * (y * W + x) + 3);
    }
  }
  return { width: W, height: H, rgba };
}
const seven = [1, 2, 3, 4, 5, 6, 7];

describe('thumbDifference', () => {
  it('ignores exposure drift and noise', () => {
    expect(thumbDifference(slide(seven), slide(seven, 0.85, 4))).toBeLessThan(CONTENT_CHANGE / 2);
  });

  it('notices one replaced line and one added line', () => {
    expect(thumbDifference(slide(seven), slide([1, 2, 3, 40, 5, 6, 7]))).toBeGreaterThan(
      CONTENT_CHANGE,
    );
    expect(thumbDifference(slide([1, 2, 3]), slide([1, 2, 3, 4]))).toBeGreaterThan(CONTENT_CHANGE);
  });

  it('counts a different size as a change', () => {
    expect(thumbDifference(slide(seven), { width: 1, height: 1, rgba: [0, 0, 0, 0] })).toBe(1);
  });
});

describe('ChangeWatcher', () => {
  it('reports a change, then settles once the new content holds still', () => {
    const w = new ChangeWatcher();
    const other = slide([1, 2, 30, 4, 5, 6, 7]);
    w.reset(slide(seven));
    expect(w.update(slide(seven))).toBe('same');
    expect(w.update(other)).toBe('changing');
    expect(w.update(other)).toBe('settled');
    expect(w.update(other)).toBe('same');
  });
});
