import { describe, expect, it, vi } from 'vitest';
import type { Quad } from '../geometry/homography';
import { BlinkAccumulator } from './blink';
import { Calibration, isWhitePhase, meanInside } from './calibration';
import { cornerError, renderScene } from './synthetic';

// Rendering the frames takes seconds on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

const W = 480;
const H = 270;
const screen: Quad = [
  [150, 60],
  [340, 70],
  [330, 200],
  [140, 190],
];
// A bright lamp and a bright window that never change.
const distractors: Array<[number, number, number, number, number]> = [
  [10, 10, 110, 250, 240],
  [380, 20, 470, 120, 255],
];

/** The calibration page at time t: white for a second, dark grey for a second. */
function frame(t: number) {
  const white = Math.floor(t) % 2 === 0;
  return renderScene({
    width: W,
    height: H,
    screen,
    background: 150,
    screenLevel: white ? 245 : 60,
    distractors,
    seed: Math.round(t * 10),
  });
}

describe('BlinkAccumulator', () => {
  it('lights up what changed and only that', () => {
    const b = new BlinkAccumulator();
    for (let t = 0; t < 2.5; t += 0.1) b.add(frame(t), t);
    const d = b.difference()!;
    const at = (x: number, y: number) => d.data[y * W + x]!;
    expect(at(240, 130)).toBeGreaterThan(150); // screen centre
    expect(at(60, 130)).toBeLessThan(30); // lamp
    expect(at(420, 70)).toBeLessThan(30); // window
    expect(b.duration).toBeCloseTo(2.4, 5);
  });
});

describe('Calibration', () => {
  it('finds the blinking screen among bright distractors', () => {
    const c = new Calibration(20, 2);
    let step = c.add(frame(0), 0);
    for (let t = 0.1; t < 4 && step.kind === 'waiting'; t += 0.1) step = c.add(frame(t), t);
    expect(step.kind).toBe('found');
    if (step.kind !== 'found') return;
    const n = (q: Quad) => q.map(([x, y]) => [x / W, y / H]) as unknown as Quad;
    expect(cornerError(n(step.quad), n(screen), W, H)).toBeLessThan(1.5);
  });

  it('gives up after the timeout when nothing blinks', () => {
    const c = new Calibration(5, 2);
    const still = frame(0);
    let step = c.add(still, 0);
    for (let t = 0.1; t < 6 && step.kind === 'waiting'; t += 0.1) step = c.add(still, t);
    expect(step.kind).toBe('timeout');
  });

  it('tells the white phase from the grey one', () => {
    const bright = meanInside(frame(0), screen);
    expect(isWhitePhase(frame(0.5), screen, bright)).toBe(true);
    expect(isWhitePhase(frame(1.5), screen, bright)).toBe(false);
  });

  it('knows the white phase when auto exposure dimmed it, but not half-black patterns', () => {
    const at = (screenLevel: number) =>
      renderScene({
        width: W,
        height: H,
        screen,
        background: 150,
        screenLevel,
        distractors,
        seed: 3,
      });
    const bright = meanInside(at(250), screen);
    // An all-white screen that the camera exposed darker than before.
    expect(isWhitePhase(at(170), screen, bright)).toBe(true);
    // The same screen with its left half black (a window pattern).
    const half = at(250);
    for (let y = 0; y < H; y++) for (let x = 0; x < 240; x++) half.data[y * W + x] = 5;
    expect(isWhitePhase(half, screen, bright)).toBe(false);
  });
});
