/**
 * Notices when the screen's content changes, from the small thumbnails the
 * renderer reads twice a second, so sharp text is dropped when the slide
 * changes and found again once the new one holds still.
 */
export type ChangeState = 'same' | 'changing' | 'settled';

/** Mean absolute difference of two thumbnails' brightness, each normalized by its mean (so exposure drift doesn't count). */
export function thumbDifference(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = Math.floor(Math.min(a.length, b.length) / 4);
  if (n === 0) return 1;
  const la = new Float32Array(n),
    lb = new Float32Array(n);
  let ma = 0,
    mb = 0;
  for (let i = 0; i < n; i++) {
    la[i] = a[i * 4]! * 0.2126 + a[i * 4 + 1]! * 0.7152 + a[i * 4 + 2]! * 0.0722;
    lb[i] = b[i * 4]! * 0.2126 + b[i * 4 + 1]! * 0.7152 + b[i * 4 + 2]! * 0.0722;
    ma += la[i]!;
    mb += lb[i]!;
  }
  ma = ma / n || 1;
  mb = mb / n || 1;
  let d = 0;
  for (let i = 0; i < n; i++) d += Math.abs(la[i]! / ma - lb[i]! / mb);
  return d / n;
}

export class ChangeWatcher {
  private reference: ArrayLike<number> | null = null;
  private previous: ArrayLike<number> | null = null;
  private moving = false;

  constructor(
    /** Difference that counts as changed content. */
    private readonly threshold = 0.04,
  ) {}

  /** Start watching from this thumbnail (the one the sharp text was made from). */
  reset(thumb: ArrayLike<number>): void {
    this.reference = thumb;
    this.previous = thumb;
    this.moving = false;
  }

  /**
   * 'changing' while the content differs from the reference and is still
   * moving; 'settled' once, when it differs but held still for a frame;
   * 'same' otherwise.
   */
  update(thumb: ArrayLike<number>): ChangeState {
    if (!this.reference || !this.previous) {
      this.reset(thumb);
      return 'same';
    }
    const fromRef = thumbDifference(thumb, this.reference);
    const fromPrev = thumbDifference(thumb, this.previous);
    this.previous = thumb;
    if (fromRef < this.threshold && !this.moving) return 'same';
    if (fromPrev >= this.threshold / 2) {
      this.moving = true;
      return 'changing';
    }
    this.moving = false;
    this.reference = thumb;
    return 'settled';
  }
}
