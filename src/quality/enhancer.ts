import {
  NO_CORRECTION,
  blendCorrection,
  estimateColor,
  luma,
  rgbaToLinear,
  type ColorCorrection,
  type ColorInputs,
} from './color';
import { FLAT_FIELD, fitFlatField, flatten, type FieldCoeffs } from './flatfield';

/** Statistics images of the straightened screen (see `Renderer.readStats`). */
export interface Stats {
  width: number;
  height: number;
  /** Average of each block, sRGB RGBA bytes, row 0 at the top. */
  rgba: Uint8Array;
  /** Darkest pixel of each block (min filter, whole colours). */
  min?: Uint8Array;
  /** Brightest pixel of each block (max filter); alpha 255 if the block clipped. */
  max?: Uint8Array;
}

/** How far each update moves towards the new estimate (0..1). */
const BLEND = 0.35;

/**
 * Turns periodic statistics of the straightened screen into smoothly
 * changing correction parameters for the color pass.
 */
export class Enhancer {
  color: ColorCorrection = NO_CORRECTION;
  field: FieldCoeffs = FLAT_FIELD;
  private primed = false;
  private calibration: {
    field: FieldCoeffs;
    gains: [number, number, number];
    white: number;
  } | null = null;

  /** Whether flat field and white come from a calibration (see `calibrate`). */
  get calibrated(): boolean {
    return this.calibration !== null;
  }

  /**
   * Measure flat field and white point from a frame of the screen showing
   * plain white (the calibration page). Until `reset`, they stay fixed and
   * only the black level follows the content. Returns false if the frame
   * does not look like an evenly lit white screen.
   */
  calibrate(rgba: Uint8Array, width: number, height: number): boolean {
    const img = rgbaToLinear(rgba, width, height);
    // The whole frame is known to be white, so strong falloff is believable.
    const field = fitFlatField(img, 0.12);
    if (field === FLAT_FIELD) return false;
    const flat = flatten(img, field);
    // Average the middle of the brightness range: no bezel, no hot spots.
    const n = width * height;
    const lum = Array.from({ length: n }, (_, p) =>
      luma(flat.data[3 * p]!, flat.data[3 * p + 1]!, flat.data[3 * p + 2]!),
    );
    const sorted = [...lum].sort((a, b) => a - b);
    const lo = sorted[Math.floor(0.2 * (n - 1))]!;
    const hi = sorted[Math.floor(0.9 * (n - 1))]!;
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    for (let p = 0; p < n; p++) {
      if (lum[p]! < lo || lum[p]! > hi) continue;
      r += flat.data[3 * p]!;
      g += flat.data[3 * p + 1]!;
      b += flat.data[3 * p + 2]!;
      count++;
    }
    if (count === 0 || r <= 0 || g <= 0 || b <= 0) return false;
    const maxC = Math.max(r, g, b);
    const gains: [number, number, number] = [maxC / r, maxC / g, maxC / b];
    const white = Math.max(
      0.3,
      Math.min(1, luma(r * gains[0], g * gains[1], b * gains[2]) / count),
    );
    this.calibration = { field, gains, white };
    this.field = field;
    this.color = { gains, white, black: Math.min(this.color.black, 0.35 * white) };
    this.primed = true;
    return true;
  }

  update(stats: Stats): void {
    const { width, height, rgba } = stats;
    const img = rgbaToLinear(rgba, width, height);
    const clipped = clippedPixels(stats);
    const inputs = (field: FieldCoeffs): ColorInputs => ({
      clipped,
      bright: stats.max && flatten(rgbaToLinear(stats.max, width, height), field),
      dark: stats.min && flatten(rgbaToLinear(stats.min, width, height), field),
    });
    const cal = this.calibration;
    if (cal) {
      // Calibrated: only the black level comes from the content.
      const est = estimateColor(flatten(img, cal.field), inputs(cal.field));
      const black = Math.min(est.black, 0.35 * cal.white);
      this.color = {
        gains: cal.gains,
        white: cal.white,
        black: this.color.black + (black - this.color.black) * BLEND,
      };
      return;
    }
    // Even out the brightness first, then judge white and black on the result.
    const field = fitFlatField(img);
    const color = estimateColor(flatten(img, field), inputs(field));
    // Jump straight to the first estimate, then ease towards later ones.
    if (this.primed) {
      this.color = blendCorrection(this.color, color, BLEND);
      this.field = this.field.map((c, i) => c + (field[i]! - c) * BLEND) as unknown as FieldCoeffs;
    } else {
      this.color = color;
      this.field = field;
    }
    this.primed = true;
  }

  reset(): void {
    this.calibration = null;
    this.color = NO_CORRECTION;
    this.field = FLAT_FIELD;
    this.primed = false;
  }
}

/**
 * Blocks where the camera saturated a channel: flagged by the max filter, or
 * (without it) seen in the average.
 */
function clippedPixels(stats: Stats): Uint8Array {
  const out = new Uint8Array(stats.width * stats.height);
  const { max, rgba } = stats;
  for (let p = 0; p < out.length; p++) {
    const i = 4 * p;
    out[p] = max
      ? max[i + 3]! >= 128
        ? 1
        : 0
      : Math.max(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!) >= 254
        ? 1
        : 0;
  }
  return out;
}
