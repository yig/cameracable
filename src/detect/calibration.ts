import type { Quad } from '../geometry/homography';
import { BlinkAccumulator } from './blink';
import { CYCLE_S } from '../calibration/patterns';
import { detectScreen } from './detector';
import { sumInPolygon, type GrayImage } from './image';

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
 * Whether `img` shows the screen inside `quad` (pixels) in its white phase:
 * its mean there is close to the brightest seen, so sub-pixel refinement can
 * use this frame.
 */
export function isWhitePhase(img: GrayImage, quad: Quad, brightestMean: number): boolean {
  const s = sumInPolygon(img, quad);
  return s.count > 0 && s.sum / s.count >= 0.9 * brightestMean;
}

/** Mean brightness inside `quad` (pixels). */
export function meanInside(img: GrayImage, quad: Quad): number {
  const s = sumInPolygon(img, quad);
  return s.count > 0 ? s.sum / s.count : 0;
}
