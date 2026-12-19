import { describe, expect, it } from 'vitest';
import type { Quad } from '../geometry/homography';
import { edgeCandidates, gradient, houghLines } from './edges';
import { createGray } from './image';
import { cornerError, renderScene } from './synthetic';

const W = 480;
const H = 270;

const screen: Quad = [
  [120, 60],
  [370, 45],
  [390, 220],
  [100, 210],
];

function errorPx(found: Quad, truth: Quad): number {
  const n = (q: Quad) => q.map(([x, y]) => [x / W, y / H]) as unknown as Quad;
  return cornerError(n(found), n(truth), W, H);
}

describe('gradient', () => {
  it('thins a vertical step to one column of edge pixels', () => {
    const img = createGray(40, 20);
    for (let y = 0; y < 20; y++) for (let x = 20; x < 40; x++) img.data[y * 40 + x] = 200;
    const g = gradient(img);
    const row = Array.from(g.edge.subarray(10 * 40, 11 * 40));
    expect(row.reduce((a, b) => a + b, 0)).toBe(1);
    expect(row.indexOf(1)).toBeGreaterThanOrEqual(19);
    expect(row.indexOf(1)).toBeLessThanOrEqual(20);
  });
});

describe('houghLines', () => {
  it('finds the four sides of a rectangle', () => {
    const img = createGray(200, 120);
    for (let y = 30; y < 90; y++) for (let x = 40; x < 160; x++) img.data[y * 200 + x] = 180;
    const lines = houghLines(gradient(img), 8, 20);
    const deg = lines.slice(0, 4).map((l) => Math.round((l.theta * 180) / Math.PI));
    expect(deg.filter((d) => d === 0 || d === 180).length).toBe(2);
    expect(deg.filter((d) => d === 90).length).toBe(2);
  });
});

describe('edgeCandidates', () => {
  it('outlines a dark-mode screen that is barely brighter than the room', () => {
    const img = renderScene({
      width: W,
      height: H,
      screen,
      background: 30,
      screenLevel: 48,
      content: [[0.1, 0.2, 0.6, 0.25]],
      contentLevel: 200,
    });
    const best = edgeCandidates(img)[0];
    expect(best).toBeDefined();
    expect(best!.confidence).toBeGreaterThan(0.8);
    expect(errorPx(best!.quad, screen)).toBeLessThan(1.5);
  });

  it('finds nothing in a featureless frame', () => {
    const img = renderScene({
      width: W,
      height: H,
      screen,
      background: 90,
      screenLevel: 90,
    });
    expect(edgeCandidates(img)).toHaveLength(0);
  });
});
