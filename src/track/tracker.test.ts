import { describe, expect, it } from 'vitest';
import type { Quad } from '../geometry/homography';
import { rng } from '../detect/synthetic';
import { OneEuroFilter } from './one-euro';
import { Tracker, meanCornerDistance } from './tracker';

const base: Quad = [
  [0.2, 0.2],
  [0.8, 0.15],
  [0.85, 0.85],
  [0.15, 0.8],
];

const shift = (q: Quad, dx: number, dy: number): Quad =>
  q.map(([x, y]) => [x + dx, y + dy]) as unknown as Quad;

function jitter(q: Quad, amount: number, rand: () => number): Quad {
  return q.map(([x, y]) => [
    x + (rand() - 0.5) * amount,
    y + (rand() - 0.5) * amount,
  ]) as unknown as Quad;
}

describe('OneEuroFilter', () => {
  it('at least halves jitter on a still signal', () => {
    const f = new OneEuroFilter(0.3, 5, 1);
    const rand = rng(3);
    let inSq = 0;
    let outSq = 0;
    for (let i = 0; i < 200; i++) {
      const noise = (rand() - 0.5) * 0.01;
      const v = f.filter(1 + noise, i * 0.2);
      if (i > 10) {
        inSq += noise * noise;
        outSq += (v - 1) * (v - 1);
      }
    }
    expect(Math.sqrt(outSq / inSq)).toBeLessThan(0.5);
  });

  it('follows a step change', () => {
    const f = new OneEuroFilter(0.3, 5, 1);
    for (let i = 0; i < 10; i++) f.filter(0, i * 0.2);
    let v = 0;
    for (let i = 10; i < 25; i++) v = f.filter(1, i * 0.2);
    expect(v).toBeGreaterThan(0.95);
  });
});

describe('Tracker', () => {
  it('auto-locks once detections are steady', () => {
    const t = new Tracker({ stableToLock: 5 });
    const rand = rng(1);
    for (let i = 0; i < 4; i++) t.update(jitter(base, 0.002, rand), 0.9, i * 0.2);
    expect(t.state).toBe('tracking');
    for (let i = 4; i < 10; i++) t.update(jitter(base, 0.002, rand), 0.9, i * 0.2);
    expect(t.state).toBe('locked');
    expect(meanCornerDistance(t.quad!, base)).toBeLessThan(0.002);
  });

  it('ignores a single outlier while locked', () => {
    const t = new Tracker();
    t.set(base);
    t.update(shift(base, 0.1, 0), 0.9, 0);
    t.update(base, 0.9, 0.2);
    expect(t.state).toBe('locked');
    expect(t.quad).toEqual(base);
  });

  it('re-acquires after consistent detections somewhere else (camera bumped)', () => {
    const t = new Tracker({ agreeToReacquire: 3 });
    t.set(base);
    const moved = shift(base, 0.05, 0.02);
    for (let i = 0; i < 2; i++) t.update(moved, 0.9, i * 0.2);
    expect(t.state).toBe('locked');
    t.update(moved, 0.9, 0.4);
    expect(t.state).toBe('tracking');
    expect(meanCornerDistance(t.quad!, moved)).toBeLessThan(1e-9);
  });

  it('does not re-acquire on disagreeing outliers', () => {
    const t = new Tracker({ agreeToReacquire: 3 });
    t.set(base);
    t.update(shift(base, 0.05, 0), 0.9, 0);
    t.update(shift(base, -0.05, 0), 0.9, 0.2);
    t.update(shift(base, 0, 0.05), 0.9, 0.4);
    expect(t.state).toBe('locked');
  });

  it('ignores low-confidence detections and falls back to searching after misses', () => {
    const t = new Tracker({ missesToSearch: 3, autoLock: false });
    t.update(base, 0.9, 0);
    for (let i = 1; i <= 3; i++) t.update(shift(base, 0.2, 0), 0.1, i * 0.2);
    expect(t.state).toBe('searching');
    expect(t.quad).toEqual(base);
  });

  it('unlock resumes tracking; manual lock holds', () => {
    const t = new Tracker({ autoLock: false });
    t.update(base, 0.9, 0);
    t.lock();
    expect(t.state).toBe('locked');
    t.unlock();
    expect(t.state).toBe('tracking');
  });
});
