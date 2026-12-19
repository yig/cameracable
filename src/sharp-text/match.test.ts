import { describe, expect, it } from 'vitest';
import {
  blurredMatch,
  blursAround,
  chooseFonts,
  columnMatch,
  gaussianBlur,
  harmonizeSizes,
  inkBound,
  inkRows,
  ncc,
  verifiedSpan,
} from './match';

describe('inkRows', () => {
  it('spans the rows holding ink', () => {
    const m = new Float32Array(4 * 6);
    for (let x = 0; x < 4; x++) m[2 * 4 + x] = m[3 * 4 + x] = 1;
    expect(inkRows(m, 4, 6)).toEqual([2, 4]);
    // Blurring spreads faint ink into more rows; the extent stays put.
    expect(inkRows(gaussianBlur(m, 4, 6, 0.7), 4, 6)).toEqual([2, 4]);
    expect(inkRows(new Float32Array(8), 4, 2)).toBeNull();
  });
});

describe('ncc', () => {
  it('is 1 for the same pattern, -1 for its inverse, 0 for a flat image', () => {
    const a = [0, 1, 0, 1, 1, 0];
    expect(
      ncc(
        a,
        a.map((v) => v * 3 + 1),
      ),
    ).toBeCloseTo(1);
    expect(
      ncc(
        a,
        a.map((v) => 1 - v),
      ),
    ).toBeCloseTo(-1);
    expect(ncc(a, [2, 2, 2, 2, 2, 2])).toBe(0);
  });
});

describe('chooseFonts', () => {
  it('uses the page font unless a line clearly prefers another', () => {
    const scores = [
      [0.9, 0.85, 0.5],
      [0.8, 0.82, 0.5], // slightly prefers font 1: keeps the page font
      [0.6, 0.62, 0.9], // a title in font 2
    ];
    expect(chooseFonts(scores, [30, 30, 8])).toEqual([0, 0, 2]);
  });
});

describe('blurredMatch', () => {
  it('prefers the stroke width that, blurred, gives the observed profile', () => {
    const w = 24,
      h = 8;
    const bar = (x0: number, x1: number) => {
      const m = new Float32Array(w * h);
      for (let y = 0; y < h; y++) for (let x = x0; x < x1; x++) m[y * w + x] = 1;
      return m;
    };
    const thin = bar(10, 12),
      bold = bar(9, 14);
    const observed = gaussianBlur(thin, w, h, 1.4);
    expect(blurredMatch(observed, thin, w, h)).toBeGreaterThan(blurredMatch(observed, bold, w, h));
    // Compared sharp, the bold bar looks more like the blurred thin one.
    expect(ncc(observed, bold)).toBeGreaterThan(ncc(observed, thin));
  });
});

describe('harmonizeSizes', () => {
  it('gives lines of about one size of one font the same size', () => {
    const sizes = [17.5, 18.2, 16.8, 35, 17.6, 18];
    const fonts = ['a', 'a', 'a', 'a', 'b', 'a'];
    expect(harmonizeSizes(sizes, fonts)).toEqual([18, 18, 18, 35, 17.6, 18]);
  });
});

describe('inkBound', () => {
  // Columns: 1 = a screen edge, 8..19 = the word's letters (with small gaps).
  const w = 24,
    h = 4;
  const mask = new Float32Array(w * h);
  for (const x of [1, 8, 9, 11, 12, 14, 15, 16, 18, 19])
    for (let y = 0; y < h; y++) mask[y * w + x] = 1;
  it('drops ink cut off from the word by a wide gap', () => {
    expect(inkBound(mask, w, h, 0, 22, 'start', 4)).toBe(8);
    expect(inkBound(mask, w, h, 0, 22, 'end', 4)).toBe(20);
  });
  it('keeps letters separated by narrow gaps', () => {
    expect(inkBound(mask, w, h, 7, 22, 'start', 4)).toBe(8);
  });
});

describe('columnMatch', () => {
  it('scores each word of a line on its own columns', () => {
    const w = 30,
      h = 6;
    const observed = new Float32Array(w * h),
      rendered = new Float32Array(w * h);
    for (let y = 1; y < 5; y++) {
      observed[y * w + 4] = rendered[y * w + 4] = 1; // a word that matches
      observed[y * w + 20] = 1; // an icon the font draws elsewhere
      rendered[1 * w + 24] = rendered[1 * w + 25] = 1;
    }
    expect(columnMatch(observed, rendered, w, h, 0, 10)).toBeGreaterThan(0.9);
    expect(columnMatch(observed, rendered, w, h, 15, 30)).toBeLessThan(0.3);
  });
});

describe('verifiedSpan', () => {
  it('drops failures at the ends and rejects the line for one in the middle', () => {
    expect(verifiedSpan([false, true, true, false])).toEqual([1, 3]);
    expect(verifiedSpan([true, false, true])).toBeNull();
    expect(verifiedSpan([false, false])).toBeNull();
    expect(verifiedSpan([true])).toEqual([0, 1]);
  });
});

describe('blursAround', () => {
  it('tries a narrow range around the measured blur', () => {
    expect(blursAround(2)).toEqual([1.5, 2, 2.6]);
    expect(Math.min(...blursAround(0.2))).toBeGreaterThanOrEqual(0.3);
  });
});
