import { describe, expect, it } from 'vitest';
import type { Point, Quad } from './homography';
import { estimateAspect, snapAspect } from './aspect';

type Vec3 = [number, number, number];

function rotation(yaw: number, pitch: number, roll: number): (v: Vec3) => Vec3 {
  const [cy, sy, cp, sp, cr, sr] = [
    Math.cos(yaw),
    Math.sin(yaw),
    Math.cos(pitch),
    Math.sin(pitch),
    Math.cos(roll),
    Math.sin(roll),
  ];
  return ([x, y, z]) => {
    // roll (z), then pitch (x), then yaw (y)
    const a = x * cr - y * sr;
    const b0 = x * sr + y * cr;
    const b = b0 * cp - z * sp;
    const c = b0 * sp + z * cp;
    return [a * cy + c * sy, b, -a * sy + c * cy];
  };
}

/** Project a w×h rectangle posed in front of a pinhole camera. */
function project(
  w: number,
  h: number,
  pose: { yaw: number; pitch: number; roll: number; dist: number; offset?: [number, number] },
  f: number,
  W: number,
  H: number,
): Quad {
  const rot = rotation(pose.yaw, pose.pitch, pose.roll);
  const [ox, oy] = pose.offset ?? [0, 0];
  const corners: Vec3[] = [
    [-w / 2, -h / 2, 0],
    [w / 2, -h / 2, 0],
    [w / 2, h / 2, 0],
    [-w / 2, h / 2, 0],
  ];
  return corners.map((c) => {
    const [x, y, z] = rot(c);
    const X = x + ox;
    const Y = y + oy;
    const Z = z + pose.dist;
    return [W / 2 + (f * X) / Z, H / 2 + (f * Y) / Z] as Point;
  }) as unknown as Quad;
}

const W = 1920;
const H = 1080;
const F = 1400;

describe('estimateAspect', () => {
  const poses = [
    { yaw: 0.5, pitch: 0.3, roll: 0.05, dist: 60 },
    { yaw: -0.4, pitch: -0.35, roll: -0.1, dist: 50, offset: [5, -3] as [number, number] },
    { yaw: 0.7, pitch: 0.15, roll: 0.0, dist: 70 },
  ];

  for (const [i, pose] of poses.entries()) {
    it(`recovers 16:10 under strong perspective (pose ${i + 1})`, () => {
      const q = project(32, 20, pose, F, W, H);
      const e = estimateAspect(q, W, H)!;
      expect(e.focalSolved).toBe(true);
      expect(e.focal).toBeCloseTo(F, -1);
      expect(e.aspect).toBeCloseTo(1.6, 3);
    });
  }

  it('is accurate when facing the screen (focal length assumed)', () => {
    const q = project(32, 18, { yaw: 0.02, pitch: 0.01, roll: 0.03, dist: 60 }, F, W, H);
    const e = estimateAspect(q, W, H)!;
    expect(Math.abs(e.aspect / (16 / 9) - 1)).toBeLessThan(0.01);
  });

  it('beats side-length averaging under perspective', () => {
    const q = project(32, 20, { yaw: 0.8, pitch: 0.1, roll: 0, dist: 45 }, F, W, H);
    const e = estimateAspect(q, W, H)!;
    expect(Math.abs(e.aspect - 1.6)).toBeLessThan(0.01);
  });

  it('handles portrait phones', () => {
    const q = project(9, 19.5, { yaw: 0.3, pitch: -0.4, roll: 0.1, dist: 30 }, F, W, H);
    expect(estimateAspect(q, W, H)!.aspect).toBeCloseTo(9 / 19.5, 3);
  });

  it('stays within 2% with half-pixel corner noise', () => {
    let seed = 42;
    const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5;
    const pose = { yaw: 0.45, pitch: 0.25, roll: 0.05, dist: 60 };
    for (let k = 0; k < 20; k++) {
      const q = project(32, 20, pose, F, W, H).map(([x, y]) => [x + rand(), y + rand()]);
      const e = estimateAspect(q as unknown as Quad, W, H)!;
      expect(Math.abs(e.aspect / 1.6 - 1)).toBeLessThan(0.02);
    }
  });
});

describe('snapAspect', () => {
  it('snaps near-misses to common ratios', () => {
    expect(snapAspect(1.59)).toEqual({ value: 1.6, label: '16:10' });
    expect(snapAspect(1.76).label).toBe('16:9');
    expect(snapAspect(0.465).label).toBe('9:19.5');
  });

  it('leaves unusual shapes alone', () => {
    expect(snapAspect(2.7)).toEqual({ value: 2.7, label: null });
  });
});
