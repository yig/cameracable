import { describe, expect, it } from 'vitest';
import { RateMeter } from './loop';

describe('RateMeter', () => {
  it('measures a steady 30 fps', () => {
    const m = new RateMeter();
    for (let i = 0; i <= 60; i++) m.tick(i * (1000 / 30));
    expect(m.rate).toBeCloseTo(30, 6);
  });

  it('reports 0 before two frames', () => {
    const m = new RateMeter();
    m.tick(0);
    expect(m.rate).toBe(0);
  });
});
