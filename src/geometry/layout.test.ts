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
    expect(outputSize(900, 16 / 9, 4096)).toEqual({ width: 1600, height: 900 });
  });

  it('clamps to the maximum size', () => {
    expect(outputSize(3000, 2, 4096)).toEqual({ width: 4096, height: 2048 });
  });
});
