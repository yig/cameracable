import {
  NO_CORRECTION,
  blendCorrection,
  estimateColor,
  luma,
  rgbaToLinear,
  type ColorCorrection,
  type ColorInputs,
  type RgbImage,
} from './color';
import type { CalibrationResult } from '../calibration/measure';
import { FLAT_FIELD, fitFlatField, flatten, type FieldCoeffs } from './flatfield';

/** Calibrated colour correction, as the renderer's colour pass uses it. */
export interface CalibrationMaps {
  /** Camera reading of the screen's white and black per location, linear RGB. */
  white: RgbImage;
  black: RgbImage;
  /** Tone curve samples, interleaved RGB, or null for none. */
  curve: Float32Array | null;
  /** 3×3 colour matrix, row-major. */
  matrix: number[];
  /** Camera exposure relative to the calibration's (drifts when unlocked). */
  exposure: number;
}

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
  /** Calibrated corrections (see `setCalibration`), or null. */
  maps: CalibrationMaps | null = null;
  /** Whether the camera's exposure stays fixed while calibrated. */
  private locked = true;

  /** Whether the colour comes from a calibration (see `setCalibration`). */
  get calibrated(): boolean {
    return this.maps !== null;
  }

  /**
   * Use measured corrections until `reset`. With the camera's exposure
   * locked they stay fixed; otherwise the white map's level follows the
   * brightest content, which exposure changes move.
   */
  setCalibration(result: CalibrationResult, locked: boolean): void {
    this.maps = {
      white: result.white,
      black: result.black,
      curve: result.curve,
      matrix: result.matrix ?? [1, 0, 0, 0, 1, 0, 0, 0, 1],
      exposure: 1,
    };
    this.locked = locked;
  }

  /** The camera's exposure was locked or unlocked. */
  setLocked(locked: boolean): void {
    this.locked = locked;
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
    if (this.maps) {
      if (!this.locked) this.followExposure(stats, this.maps);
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

  /**
   * Unlocked camera: estimate the exposure change from the brightest
   * content (the max image, where not clipped), which should read as the
   * white map there. Content without white underestimates it, so this only
   * ranges within a factor of 2 and eases slowly.
   */
  private followExposure(stats: Stats, maps: CalibrationMaps): void {
    if (!stats.max || stats.width !== maps.white.width || stats.height !== maps.white.height) {
      return;
    }
    const max = rgbaToLinear(stats.max, stats.width, stats.height);
    const w = maps.white.data;
    const ratios: number[] = [];
    for (let p = 0; p < stats.width * stats.height; p++) {
      if (stats.max[4 * p + 3]! >= 128) continue;
      const lw = luma(w[3 * p]!, w[3 * p + 1]!, w[3 * p + 2]!);
      const lm = luma(max.data[3 * p]!, max.data[3 * p + 1]!, max.data[3 * p + 2]!);
      if (lw > 1e-3) ratios.push(lm / lw);
    }
    if (ratios.length < 16) return;
    ratios.sort((a, b) => a - b);
    const target = Math.max(0.5, Math.min(2, ratios[Math.floor(0.99 * (ratios.length - 1))]!));
    this.maps = { ...maps, exposure: maps.exposure + (target - maps.exposure) * BLEND };
  }

  reset(): void {
    this.maps = null;
    this.locked = true;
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
