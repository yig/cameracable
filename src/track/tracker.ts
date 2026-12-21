import type { Quad } from '../geometry/homography';
import { OneEuroFilter } from './one-euro';

export type TrackState = 'searching' | 'tracking' | 'locked';

export interface TrackerOptions {
  /** Detections below this confidence are treated as misses. */
  minConfidence: number;
  /** Mean corner movement (normalized) under which a detection counts as steady. */
  steadyThreshold: number;
  /** Consecutive steady detections before auto-locking. */
  stableToLock: number;
  /** While locked: displacement (normalized) that counts as the screen having moved. */
  moveThreshold: number;
  /** While locked: consecutive agreeing "moved" detections needed to re-acquire. */
  agreeToReacquire: number;
  /** Consecutive misses before tracking falls back to searching. */
  missesToSearch: number;
  autoLock: boolean;
}

export const DEFAULT_TRACKER_OPTIONS: TrackerOptions = {
  minConfidence: 0.35,
  steadyThreshold: 0.004,
  stableToLock: 8,
  moveThreshold: 0.012,
  agreeToReacquire: 3,
  missesToSearch: 10,
  autoLock: true,
};

/** Mean distance between corresponding corners. */
export function meanCornerDistance(a: Quad, b: Quad): number {
  return a.reduce((s, p, i) => s + Math.hypot(p[0] - b[i]![0], p[1] - b[i]![1]), 0) / 4;
}

/**
 * Turns noisy per-frame detections into stable corners for a camera that
 * mostly stays still. Pure: time is passed in, no browser APIs.
 */
export class Tracker {
  readonly options: TrackerOptions;
  private filters = Array.from({ length: 8 }, () => new OneEuroFilter(0.3, 5, 1));
  private current: Quad | null = null;
  private lastRaw: Quad | null = null;
  private steady = 0;
  private misses = 0;
  private pending: Quad[] = [];
  private _state: TrackState = 'searching';

  constructor(options: Partial<TrackerOptions> = {}) {
    this.options = { ...DEFAULT_TRACKER_OPTIONS, ...options };
  }

  get state(): TrackState {
    return this._state;
  }

  /** Method form of `state === 'locked'`, so callers re-read it after updates. */
  isLocked(): boolean {
    return this._state === 'locked';
  }

  /** The corners to render with, or null before anything was found. */
  get quad(): Quad | null {
    return this.current;
  }

  /** Feed one detection result; `t` in seconds. Returns the corners to use. */
  update(quad: Quad | null, confidence: number, t: number): Quad | null {
    const hit = quad !== null && confidence >= this.options.minConfidence;
    if (this._state === 'locked') {
      if (hit) this.considerMove(quad, t);
      return this.current;
    }

    if (!hit) {
      this.misses++;
      this.steady = 0;
      if (this.misses >= this.options.missesToSearch) this._state = 'searching';
      return this.current;
    }

    this.misses = 0;
    if (this._state === 'searching') this.resetFilters();
    this._state = 'tracking';
    this.steady =
      this.lastRaw && meanCornerDistance(quad, this.lastRaw) < this.options.steadyThreshold
        ? this.steady + 1
        : 0;
    this.lastRaw = quad;
    this.current = this.smooth(quad, t);
    if (this.options.autoLock && this.steady >= this.options.stableToLock) this.lock();
    return this.current;
  }

  /** Freeze the current corners. */
  lock(): void {
    if (!this.current) return;
    this._state = 'locked';
    this.pending = [];
  }

  /** Resume following detections. */
  unlock(): void {
    if (this._state !== 'locked') return;
    this._state = 'tracking';
    this.steady = 0;
  }

  /** Set corners directly (manual edit or restore); they start locked. */
  set(quad: Quad): void {
    this.current = quad;
    this.lastRaw = quad;
    this.resetFilters();
    this._state = 'locked';
    this.pending = [];
  }

  /** Forget sightings elsewhere that have not yet added up to a move. */
  forgetMoves(): void {
    this.pending = [];
  }

  /** Replace the corners with a more accurate estimate, keeping the state. */
  refine(quad: Quad): void {
    this.current = quad;
    this.lastRaw = quad;
  }

  reset(): void {
    this.current = null;
    this.lastRaw = null;
    this.steady = 0;
    this.misses = 0;
    this.pending = [];
    this.resetFilters();
    this._state = 'searching';
  }

  /**
   * While locked, only a consistent, confident detection somewhere else
   * (e.g. after the camera was bumped) re-acquires the screen.
   */
  private considerMove(quad: Quad, t: number): void {
    if (!this.current) return;
    if (meanCornerDistance(quad, this.current) < this.options.moveThreshold) {
      this.pending = [];
      return;
    }
    const last = this.pending[this.pending.length - 1];
    if (last && meanCornerDistance(quad, last) > this.options.moveThreshold) this.pending = [];
    this.pending.push(quad);
    if (this.pending.length >= this.options.agreeToReacquire) {
      this.pending = [];
      this.resetFilters();
      this.current = this.smooth(quad, t);
      this.lastRaw = quad;
      this.steady = 0;
      this._state = 'tracking';
    }
  }

  private smooth(quad: Quad, t: number): Quad {
    return quad.map(([x, y], i) => [
      this.filters[2 * i]!.filter(x, t),
      this.filters[2 * i + 1]!.filter(y, t),
    ]) as unknown as Quad;
  }

  private resetFilters(): void {
    this.filters.forEach((f) => f.reset());
  }
}
