import { createGray, type GrayImage } from './image';

/**
 * Finds what changes over time: keeps the per-pixel minimum and maximum of
 * a run of frames. When the calibration page alternates the shared screen
 * between white and dark grey, `difference()` is bright exactly on the
 * screen and dark everywhere else, however bright the room is.
 */
export class BlinkAccumulator {
  private min: Uint8Array | null = null;
  private max: Uint8Array | null = null;
  private width = 0;
  private height = 0;
  private start = 0;
  private last = 0;
  frames = 0;

  /** Add a frame taken at time `t` (seconds). A size change restarts. */
  add(img: GrayImage, t: number): void {
    if (!this.min || !this.max || img.width !== this.width || img.height !== this.height) {
      this.width = img.width;
      this.height = img.height;
      this.min = Uint8Array.from(img.data);
      this.max = Uint8Array.from(img.data);
      this.start = t;
      this.last = t;
      this.frames = 1;
      return;
    }
    const { min, max } = this;
    const d = img.data;
    for (let i = 0; i < d.length; i++) {
      const v = d[i]!;
      if (v < min[i]!) min[i] = v;
      if (v > max[i]!) max[i] = v;
    }
    this.last = t;
    this.frames++;
  }

  /** Seconds between the first and last frame. */
  get duration(): number {
    return this.frames > 0 ? this.last - this.start : 0;
  }

  /** Per-pixel max − min, or null before any frame. */
  difference(): GrayImage | null {
    if (!this.min || !this.max) return null;
    const out = createGray(this.width, this.height);
    for (let i = 0; i < out.data.length; i++) out.data[i] = this.max[i]! - this.min[i]!;
    return out;
  }

  /** Per-pixel maximum (the screen at its brightest), or null before any frame. */
  brightest(): GrayImage | null {
    if (!this.max) return null;
    const out = createGray(this.width, this.height);
    out.data.set(this.max);
    return out;
  }

  reset(): void {
    this.min = null;
    this.max = null;
    this.frames = 0;
  }
}
