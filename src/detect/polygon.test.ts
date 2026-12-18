import { describe, expect, it } from 'vitest';
import {
  convexHull,
  fitLine,
  intersectLines,
  maxAreaQuad,
  signedArea,
  simplifyClosed,
  type Pt,
} from './polygon';

describe('convexHull', () => {
  it('drops interior points and has positive (clockwise on screen) area', () => {
    const pts: Pt[] = [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
      [1, 1],
      [1, 0],
    ];
    const hull = convexHull(pts);
    expect(hull).toHaveLength(4);
    expect(signedArea(hull)).toBe(4);
  });
});

describe('simplifyClosed and maxAreaQuad', () => {
  it('reduces a densely sampled rectangle to its four corners', () => {
    const pts: Pt[] = [];
    for (let i = 0; i < 40; i++) pts.push([i, 0]);
    for (let i = 0; i < 20; i++) pts.push([40, i]);
    for (let i = 40; i > 0; i--) pts.push([i, 20]);
    for (let i = 20; i > 0; i--) pts.push([0, i]);
    const simple = simplifyClosed(pts, 0.5);
    expect(simple).toHaveLength(4);
    const quad = maxAreaQuad(simple)!;
    expect(Math.abs(signedArea(quad))).toBe(800);
  });
});

describe('fitLine and intersectLines', () => {
  it('fits lines and intersects them', () => {
    const l1 = fitLine([
      [0, 1],
      [1, 1],
      [2, 1],
    ])!;
    const l2 = fitLine([
      [3, 0],
      [3, 5],
    ])!;
    const p = intersectLines(l1, l2)!;
    expect(p[0]).toBeCloseTo(3, 9);
    expect(p[1]).toBeCloseTo(1, 9);
  });
});
