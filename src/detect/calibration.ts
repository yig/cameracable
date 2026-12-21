import type { Quad } from '../geometry/homography';
import { BlinkAccumulator } from './blink';
import { CYCLE_S } from '../calibration/patterns';
import { detectScreen } from './detector';
import { forEachInPolygon, sumInPolygon, type GrayImage } from './image';

export type CalibrationStep =
  | { kind: 'waiting' }
  /** Screen found (pixel corners of the detection image, TL TR BR BL). */
  | { kind: 'found'; quad: Quad; confidence: number }
  | { kind: 'timeout' };

/**
 * Finds the shared screen while it shows the calibration page: frames are
 * accumulated over a little more than one cycle of its patterns (every spot
 * of the screen is white in some and black in others), and the region that
 * changed is detected like a bright screen. The accumulator restarts
 * every few cycles so a bumped camera or a passing hand does not smear it.
 * Pure: frames in, decisions out, so it is unit-tested without a camera.
 */
export class Calibration {
  private readonly blink = new BlinkAccumulator();
  private started = -1;
  private lastTry = -1;

  private readonly windowS: number;

  constructor(
    private readonly timeoutS = 45,
    /** Length of the page's pattern cycle, seconds. */
    private readonly cycleS = CYCLE_S,
  ) {
    this.windowS = 2.5 * cycleS;
  }

  /** Feed a grayscale detection-size frame taken at time `t` (seconds). */
  add(img: GrayImage, t: number): CalibrationStep {
    if (this.started < 0) this.started = t;
    if (t - this.started > this.timeoutS) return { kind: 'timeout' };
    if (this.blink.frames > 0 && this.blink.duration > this.windowS) this.blink.reset();
    this.blink.add(img, t);
    // Try once a full cycle has been seen, then twice a second.
    if (this.blink.duration < 1.05 * this.cycleS || t - this.lastTry < 0.5) {
      return { kind: 'waiting' };
    }
    this.lastTry = t;
    const diff = this.blink.difference()!;
    const d = detectScreen(diff, { minConfidence: 0.5 });
    if (!d.quad) return { kind: 'waiting' };
    const quad = d.quad.map(([x, y]) => [x * diff.width, y * diff.height]) as unknown as Quad;
    return { kind: 'found', quad, confidence: d.confidence };
  }

  /** Per-pixel maximum of the current run of frames. */
  brightest(): GrayImage | null {
    return this.blink.brightest();
  }
}

/**
 * Mean of the brightest frame seen inside `quad` (pixels): the screen in its
 * white phase, for `isWhitePhase`.
 */
export function brightestMean(c: Calibration, quad: Quad): number {
  const b = c.brightest();
  return b ? meanInside(b, quad) : 0;
}

/**
 * Whether `img` shows the screen inside `quad` (pixels) in its white phase,
 * so sub-pixel refinement can use this frame: evenly bright (every other
 * pattern is at least a fifth black), and not much dimmer than the
 * brightest seen. Not close to it: a phone's auto exposure darkens the
 * whole frame when the screen turns all white, so the white phase can look
 * dimmer than the white halves of the other patterns did.
 */
export function isWhitePhase(img: GrayImage, quad: Quad, brightestMean: number): boolean {
  // Stay clear of the edges: the corners are only roughly known yet.
  const cx = quad.reduce((s, p) => s + p[0], 0) / 4;
  const cy = quad.reduce((s, p) => s + p[1], 0) / 4;
  const inner = quad.map(([x, y]) => [cx + 0.8 * (x - cx), cy + 0.8 * (y - cy)] as const);
  const values: number[] = [];
  forEachInPolygon(img, inner, (v) => values.push(v));
  if (values.length < 16) return false;
  values.sort((a, b) => a - b);
  const p10 = values[Math.floor(0.1 * (values.length - 1))]!;
  const p90 = values[Math.floor(0.9 * (values.length - 1))]!;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  return p10 >= 0.6 * p90 && mean >= 0.45 * brightestMean;
}

/** Mean brightness inside `quad` (pixels). */
export function meanInside(img: GrayImage, quad: Quad): number {
  const s = sumInPolygon(img, quad);
  return s.count > 0 ? s.sum / s.count : 0;
}
