/**
 * One calibration, from pressing Calibrate to a result: find the screen
 * showing the calibration page, fit its corners, lock the camera, and
 * measure every pattern. It owns the stages, the timeouts and the camera
 * lock it took; whatever it needs from the app goes through
 * `CalibrationHost`, so it is unit-tested without a browser. Times are
 * milliseconds.
 */
import { Calibration, brightestMean, isWhitePhase } from '../detect/calibration';
import type { GrayImage } from '../detect/image';
import type { Quad } from '../geometry/homography';
import { rgbaToLinear, type RgbImage } from '../quality/color';
import type { Stats } from '../quality/enhancer';
import {
  buildCalibration,
  classify,
  measureBlur,
  templates,
  type CalibrationResult,
} from './measure';
import { CYCLE_S, PHASE_COUNT } from './patterns';
import { buildReference, type ExposureReference } from './reference';

/** A brightness image of the squares pattern, for the blur. */
export interface SharpImage {
  gray: Float32Array;
  width: number;
  height: number;
}

export interface CalibrationHost {
  /** The screen was found: use these corners (normalized) and hold them. */
  setCorners(quad: Quad): void;
  /** Fit the corners more exactly on the current frame. */
  refineCorners(): Promise<void>;
  /** The corners in use. */
  corners(): Quad;
  /**
   * Hold the camera's automatic settings. `held`: exposure and white
   * balance now stay fixed; `taken`: this call locked something, to be
   * released with `releaseCamera`.
   */
  lockCamera(): Promise<{ held: boolean; taken: boolean }>;
  releaseCamera(): void;
  /** The straightened image at full detail, as the camera saw it. */
  readSharp(): SharpImage | null;
  /** Progress for the user. */
  report(text: string): void;
  /** Called once, however the calibration ends. */
  finish(outcome: CalibrationOutcome): void;
}

export type CalibrationOutcome =
  | {
      kind: 'measured';
      result: CalibrationResult;
      reference: ExposureReference | null;
      /** Exposure and white balance are held by the camera. */
      held: boolean;
      /** Width of the image the blur was measured on, pixels. */
      sharpWidth: number;
      /** The white screen was too bright for the camera in places. */
      clipped: boolean;
    }
  | { kind: 'not-found' }
  /** Corners found, but the patterns could not be measured. */
  | { kind: 'not-measured' }
  | { kind: 'cancelled' };

export type CalibrationStage = 'search' | 'refine' | 'refining' | 'settle' | 'measure' | 'done';

/** Readings kept per phase, and the least each phase needs. */
const MAX_SAMPLES = 8;
const MIN_SAMPLES = 2;
/** Pictures of the squares to try for the blur before doing without it. */
const MAX_SHARP_TRIES = 6;
/** Time for a camera to settle after locking. */
const SETTLE_MS = 600;
/**
 * A phase must be recognized in two readings in a row, so none is caught
 * half-way between two. When readings come further apart than this, there
 * may not be two of a phase, and one clear match has to do.
 */
const SLOW_READINGS_MS = 250;
/** Share of the white screen clipped that is worth a warning. */
const MAX_CLIPPED = 0.2;

export class CalibrationSession {
  stage: CalibrationStage = 'search';
  private quad: Quad | null = null; // detection pixels
  private bright = 0;
  private since = 0;
  private held = false;
  private taken = false;

  private tpl: Float32Array[] = [];
  private size = '';
  private samples: RgbImage[][] = [];
  private views: RgbImage[][] = [];
  private last: number | null = null;
  private lastReading = 0;
  private clippedShare = 0;
  private sharp: SharpImage | null = null;
  private sharpDone = false;
  private sharpTries = 0;

  constructor(
    private readonly host: CalibrationHost,
    private readonly finder = new Calibration(),
  ) {}

  /** The corners are found and must stay put: half-black patterns mislead the detector. */
  get holdsCorners(): boolean {
    return this.stage !== 'search' && this.stage !== 'done';
  }

  /** Statistics of every frame are wanted (`addStats`). */
  get measuring(): boolean {
    return this.stage === 'measure';
  }

  /** Feed a detection-size frame, about ten times a second. */
  addFrame(gray: GrayImage, now: number): void {
    switch (this.stage) {
      case 'search':
        this.search(gray, now);
        break;
      case 'refine': {
        const white = isWhitePhase(gray, this.quad!, this.bright);
        // No frame looked like the white pattern for two cycles: carry on
        // with the corners as found rather than wait for ever.
        if (white || now - this.since > 2 * CYCLE_S * 1000) void this.refineAndLock(white);
        break;
      }
      case 'settle':
        if (this.since === 0) this.since = now;
        if (now - this.since >= (this.taken ? SETTLE_MS : 0)) {
          this.stage = 'measure';
          this.since = now;
          this.host.report('Found the screen. Measuring its patterns…');
        }
        break;
      default:
        break;
    }
  }

  /** Feed the statistics of a frame while `measuring`. */
  addStats(stats: Stats, aspect: number, now: number): void {
    if (this.stage !== 'measure') return;
    const size = `${stats.width}x${stats.height}`;
    if (size !== this.size) {
      // (Re)start at this size.
      this.size = size;
      this.tpl = templates(stats.width, stats.height, aspect);
      this.samples = Array.from({ length: PHASE_COUNT }, () => []);
      this.views = Array.from({ length: PHASE_COUNT }, () => []);
      this.last = null;
      this.since = now;
    }
    const img = rgbaToLinear(stats.rgba, stats.width, stats.height);
    const phase = classify(img, this.tpl);
    const slow = this.lastReading > 0 && now - this.lastReading > SLOW_READINGS_MS;
    this.lastReading = now;
    if (phase !== null && (phase === this.last || slow)) this.keep(phase, img, stats);
    this.last = phase;
    const complete = this.samples.every((s) => s.length >= MIN_SAMPLES) && this.sharpDone;
    if (complete || now - this.since > 2.5 * CYCLE_S * 1000) this.build(aspect);
  }

  /** Stop, giving the camera back as it was. */
  cancel(): void {
    this.end({ kind: 'cancelled' });
  }

  private search(gray: GrayImage, now: number): void {
    const step = this.finder.add(gray, now / 1000);
    if (step.kind === 'timeout') {
      this.end({ kind: 'not-found' });
    } else if (step.kind === 'found') {
      this.quad = step.quad;
      this.bright = brightestMean(this.finder, step.quad);
      this.stage = 'refine';
      this.since = now;
      this.host.setCorners(
        step.quad.map(([x, y]) => [x / gray.width, y / gray.height]) as unknown as Quad,
      );
      this.host.report('Found the screen. Fitting its edges…');
    }
  }

  private async refineAndLock(white: boolean): Promise<void> {
    this.stage = 'refining';
    // Refining on a patterned frame would pull the edges to the patterns.
    if (white) await this.host.refineCorners().catch(() => undefined);
    if (this.ended()) return;
    const lock = await this.host.lockCamera().catch(() => ({ held: false, taken: false }));
    if (this.ended()) {
      // Cancelled while the camera was locking.
      if (lock.taken) this.host.releaseCamera();
      return;
    }
    this.held = lock.held;
    this.taken = lock.taken;
    this.since = 0;
    this.stage = 'settle';
  }

  /** (A method, so the compiler does not assume the stage survives an await.) */
  private ended(): boolean {
    return this.stage === 'done';
  }

  private keep(phase: number, img: RgbImage, stats: Stats): void {
    const list = this.samples[phase]!;
    if (list.length < MAX_SAMPLES) {
      list.push(img);
      const cam = stats.camera;
      if (cam) this.views[phase]!.push(rgbaToLinear(cam.rgba, cam.width, cam.height));
      if (phase === 0) this.clippedShare = Math.max(this.clippedShare, clippedShare(stats.rgba));
    }
    if (phase === PHASE_COUNT - 1 && !this.sharpDone) this.readSharp();
  }

  /**
   * Statistics arrive a few frames late, so on a slow device the picture may
   * already show the next pattern: keep one the blur can be measured on, and
   * settle for none after a few tries.
   */
  private readSharp(): void {
    const image = this.host.readSharp();
    if (!image) return;
    this.sharpTries++;
    if (measureBlur(image.gray, image.width, image.height) !== null) {
      this.sharp = image;
      this.sharpDone = true;
    } else if (this.sharpTries >= MAX_SHARP_TRIES) {
      this.sharpDone = true;
    }
  }

  private build(aspect: number): void {
    const result = buildCalibration(this.samples, aspect, this.sharp ?? undefined);
    if (!result) {
      this.end({ kind: 'not-measured' });
      return;
    }
    this.end({
      kind: 'measured',
      result,
      reference: buildReference(this.views, result.exposures, this.host.corners()),
      held: this.held,
      sharpWidth: this.sharp?.width ?? 0,
      clipped: this.clippedShare > MAX_CLIPPED,
    });
  }

  private end(outcome: CalibrationOutcome): void {
    if (this.stage === 'done') return;
    this.stage = 'done';
    // A successful calibration keeps the lock: its maps rely on it.
    if (this.taken && outcome.kind !== 'measured') this.host.releaseCamera();
    this.host.finish(outcome);
  }
}

/** Share of pixels with a channel at (nearly) the top of its range. */
function clippedShare(rgba: ArrayLike<number>): number {
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (Math.max(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!) >= 252) n++;
  }
  return rgba.length ? (4 * n) / rgba.length : 0;
}
