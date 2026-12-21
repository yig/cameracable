/**
 * Notices when the screen's content changes, from the small thumbnails the
 * renderer reads twice a second, so sharp text is dropped when the slide
 * changes and found again once the new one holds still.
 */
export type ChangeState = 'same' | 'changing' | 'settled';

/** Tile difference that counts as new content. */
export const CONTENT_CHANGE = 0.06;

/** A small RGBA image of the screen (the renderer's statistics). */
export interface Thumb {
  width: number;
  height: number;
  rgba: ArrayLike<number>;
}

/** Side of the tiles compared, thumbnail pixels (about two lines of text high). */
const TILE = 8;

/**
 * How much the content changed: the largest mean brightness difference of
 * any `TILE`-sized tile, each thumbnail normalized by its mean (so exposure
 * drift doesn't count). By tile, because replacing one line of a slide
 * hardly moves the average of the whole image. Tiles overlap by half so a
 * change is not split between two.
 */
export function thumbDifference(ta: Thumb, tb: Thumb): number {
  if (ta.width !== tb.width || ta.height !== tb.height) return 1;
  const { rgba: a, width, height } = ta;
  const b = tb.rgba;
  const n = width * height;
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
  let worst = 0;
  const step = TILE / 2;
  for (let y0 = 0; y0 === 0 || y0 + TILE <= height + step - 1; y0 += step) {
    for (let x0 = 0; x0 === 0 || x0 + TILE <= width + step - 1; x0 += step) {
      let d = 0;
      let count = 0;
      for (let y = y0; y < Math.min(height, y0 + TILE); y++) {
        for (let x = x0; x < Math.min(width, x0 + TILE); x++) {
          const i = y * width + x;
          d += Math.abs(la[i]! / ma - lb[i]! / mb);
          count++;
        }
      }
      if (count > 0) worst = Math.max(worst, d / count);
    }
  }
  return worst;
}

export class ChangeWatcher {
  private reference: Thumb | null = null;
  private previous: Thumb | null = null;
  private moving = false;

  constructor(
    /** Difference that counts as changed content. */
    private readonly threshold = CONTENT_CHANGE,
  ) {}

  /** Start watching from this thumbnail (the one the sharp text was made from). */
  reset(thumb: Thumb): void {
    this.reference = thumb;
    this.previous = thumb;
    this.moving = false;
  }

  /**
   * 'changing' while the content differs from the reference and is still
   * moving; 'settled' once, when it differs but held still for a frame;
   * 'same' otherwise.
   */
  update(thumb: Thumb): ChangeState {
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
