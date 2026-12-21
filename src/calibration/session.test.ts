import { describe, expect, it, vi } from 'vitest';
import type { Calibration, CalibrationStep } from '../detect/calibration';
import type { GrayImage } from '../detect/image';
import type { Quad } from '../geometry/homography';
import { linearToSrgb, srgbToLinear } from '../quality/color';
import type { Stats } from '../quality/enhancer';
import { colorAt, phases } from './patterns';
import { CalibrationSession, type CalibrationHost, type CalibrationOutcome } from './session';

const W = 64;
const H = 36;
const ASPECT = 16 / 9;
const box: Quad = [
  [10, 10],
  [54, 10],
  [54, 26],
  [10, 26],
];

/** Finds the screen in the second frame (or times out). */
function finder(end: 'found' | 'timeout' = 'found'): Calibration {
  let n = 0;
  return {
    add: (): CalibrationStep => {
      if (++n < 2) return { kind: 'waiting' };
      return end === 'found' ? { kind: 'found', quad: box, confidence: 1 } : { kind: 'timeout' };
    },
    brightest: () => white,
  } as unknown as Calibration;
}

const gray = (f: (x: number) => number): GrayImage => ({
  width: W,
  height: H,
  data: Uint8Array.from({ length: W * H }, (_, p) => f(p % W)),
});
const white = gray(() => 200);
const halves = gray((x) => (x < 32 ? 10 : 200));

function stats(phase: number, level = 0.7): Stats {
  const rgba = new Uint8Array(W * H * 4).fill(255);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const s = colorAt(phases(ASPECT)[phase]!, (x + 0.5) / W, (y + 0.5) / H, ASPECT);
      s.forEach((v, c) => {
        const lin = Math.min(1, level * srgbToLinear(v) + 0.03);
        rgba[4 * (y * W + x) + c] = Math.round(255 * linearToSrgb(lin));
      });
    }
  }
  return { width: W, height: H, rgba };
}

function setup(over: Partial<CalibrationHost> = {}, end: 'found' | 'timeout' = 'found') {
  const outcomes: CalibrationOutcome[] = [];
  const host: CalibrationHost = {
    setCorners: vi.fn(),
    refineCorners: vi.fn().mockResolvedValue(undefined),
    corners: () => box,
    lockCamera: vi.fn().mockResolvedValue({ held: true, taken: true }),
    releaseCamera: vi.fn(),
    readSharp: () => ({ gray: new Float32Array(4), width: 2, height: 2 }),
    report: vi.fn(),
    finish: (o) => outcomes.push(o),
    ...over,
  };
  const session = new CalibrationSession(host, finder(end));
  return { session, host, outcomes };
}

/** Let promise callbacks run. */
const settle = () => new Promise((r) => setTimeout(r, 0));

/** Up to `measure`, at t = 2000 ms. */
async function toMeasure(session: CalibrationSession) {
  session.addFrame(halves, 0);
  session.addFrame(halves, 100);
  session.addFrame(white, 200);
  await settle();
  session.addFrame(white, 300);
  session.addFrame(white, 2000);
}

describe('CalibrationSession', () => {
  it('finds, refines on white, locks, settles and measures', async () => {
    const { session, host, outcomes } = setup();
    session.addFrame(halves, 0);
    session.addFrame(halves, 100);
    expect(host.setCorners).toHaveBeenCalledOnce();
    expect(session.holdsCorners).toBe(true);
    session.addFrame(halves, 200);
    expect(host.refineCorners).not.toHaveBeenCalled();
    session.addFrame(white, 300);
    await settle();
    expect(host.refineCorners).toHaveBeenCalledOnce();
    session.addFrame(white, 400);
    expect(session.measuring).toBe(false);
    session.addFrame(white, 1100);
    expect(session.measuring).toBe(true);
    let t = 1200;
    for (let round = 0; round < 2; round++) {
      for (let k = 0; k < 10; k++) {
        for (let i = 0; i < 2; i++) session.addStats(stats(k), ASPECT, (t += 100));
      }
    }
    expect(outcomes).toHaveLength(1);
    const o = outcomes[0]!;
    if (o.kind !== 'measured') throw new Error(o.kind);
    expect(o.held).toBe(true);
    expect(o.clipped).toBe(false);
    expect(o.sharpWidth).toBe(2);
    // The maps rely on the lock, so it stays.
    expect(host.releaseCamera).not.toHaveBeenCalled();
    expect(session.holdsCorners).toBe(false);
  });

  it('works with a single reading per pattern on a slow device', async () => {
    const { session, outcomes } = setup();
    await toMeasure(session);
    let t = 2000;
    for (let round = 0; round < 3; round++) {
      for (let k = 0; k < 10; k++) session.addStats(stats(k), ASPECT, (t += 750));
    }
    expect(outcomes[0]?.kind).toBe('measured');
  });

  it('reports a white screen too bright for the camera', async () => {
    const { session, outcomes } = setup();
    await toMeasure(session);
    let t = 2000;
    for (let round = 0; round < 2; round++) {
      for (let k = 0; k < 10; k++) {
        for (let i = 0; i < 2; i++) session.addStats(stats(k, 1.1), ASPECT, (t += 100));
      }
    }
    expect(outcomes[0]).toMatchObject({ kind: 'measured', clipped: true });
  });

  it('carries on without refining if white never shows', async () => {
    const { session, host } = setup();
    session.addFrame(halves, 0);
    session.addFrame(halves, 100);
    session.addFrame(halves, 16_000);
    await settle();
    session.addFrame(halves, 16_100);
    session.addFrame(halves, 17_000);
    expect(host.refineCorners).not.toHaveBeenCalled();
    expect(session.measuring).toBe(true);
  });

  it('gives up when the patterns cannot be recognized, and releases the camera', async () => {
    const { session, host, outcomes } = setup();
    await toMeasure(session);
    const flat: Stats = { width: W, height: H, rgba: new Uint8Array(W * H * 4).fill(90) };
    session.addStats(flat, ASPECT, 2100);
    session.addStats(flat, ASPECT, 25_000);
    expect(outcomes).toEqual([{ kind: 'not-measured' }]);
    expect(host.releaseCamera).toHaveBeenCalledOnce();
  });

  it('reports a screen that was not found', () => {
    const { session, outcomes } = setup({}, 'timeout');
    session.addFrame(halves, 0);
    session.addFrame(halves, 100);
    expect(outcomes).toEqual([{ kind: 'not-found' }]);
  });

  it('releases a lock that arrives after it was cancelled', async () => {
    let locked: (r: { held: boolean; taken: boolean }) => void = () => undefined;
    const { session, host, outcomes } = setup({
      lockCamera: () => new Promise((resolve) => (locked = resolve)),
    });
    session.addFrame(halves, 0);
    session.addFrame(halves, 100);
    session.addFrame(white, 200);
    await settle();
    session.cancel();
    session.cancel();
    expect(outcomes).toEqual([{ kind: 'cancelled' }]);
    expect(host.releaseCamera).not.toHaveBeenCalled();
    locked({ held: true, taken: true });
    await settle();
    expect(host.releaseCamera).toHaveBeenCalledOnce();
    expect(session.stage).toBe('done');
  });
});
