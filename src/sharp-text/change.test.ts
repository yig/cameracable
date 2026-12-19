import { describe, expect, it } from 'vitest';
import { ChangeWatcher, thumbDifference } from './change';

const thumb = (f: (i: number) => number) => {
  const a = new Uint8Array(64 * 4);
  for (let i = 0; i < 64; i++) a.fill(f(i), i * 4, i * 4 + 3);
  return a;
};
const slide1 = thumb((i) => (i % 8 < 4 ? 240 : 40));
const slide2 = thumb((i) => (i < 32 ? 240 : 60));

describe('thumbDifference', () => {
  it('ignores an overall exposure change', () => {
    expect(
      thumbDifference(
        slide1,
        thumb((i) => (i % 8 < 4 ? 216 : 36)),
      ),
    ).toBeLessThan(0.01);
    expect(thumbDifference(slide1, slide2)).toBeGreaterThan(0.2);
  });
});

describe('ChangeWatcher', () => {
  it('reports a change, then settles once the new content holds still', () => {
    const w = new ChangeWatcher();
    w.reset(slide1);
    expect(w.update(slide1)).toBe('same');
    expect(w.update(slide2)).toBe('changing');
    expect(w.update(slide2)).toBe('settled');
    expect(w.update(slide2)).toBe('same');
  });
});
