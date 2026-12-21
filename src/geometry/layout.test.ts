import { describe, expect, it } from 'vitest';
import { fitRect, outputSize } from './layout';

describe('fitRect', () => {
  it('pillarboxes a 4:3 image in a 16:9 box', () => {
    expect(fitRect(1600, 900, 4 / 3)).toEqual({ x: 200, y: 0, width: 1200, height: 900 });
  });

  it('letterboxes a 16:9 image in a square box', () => {
    expect(fitRect(1000, 1000, 16 / 9)).toEqual({ x: 0, y: 218, width: 1000, height: 563 });
  });
});

describe('outputSize', () => {
  it('keeps the captured height at the requested aspect', () => {
    const quad = { width: 1500, height: 900 };
    expect(outputSize(quad, 16 / 9, 4096)).toEqual({ width: 1600, height: 900 });
  });

  it('keeps the captured width when the height is foreshortened', () => {
    const quad = { width: 1600, height: 640 };
    expect(outputSize(quad, 16 / 9, 4096)).toEqual({ width: 1600, height: 900 });
  });

  it('clamps to the maximum size', () => {
    expect(outputSize({ width: 6000, height: 3000 }, 2, 4096)).toEqual({
      width: 4096,
      height: 2048,
    });
  });
});
