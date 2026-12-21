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
import { exposureFrom, type Exposure, type ExposureReference } from '../calibration/reference';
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
  exposure: Exposure;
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
  /** Small view of the whole camera frame, sRGB RGBA bytes. */
  camera?: { width: number; height: number; rgba: Uint8Array };
}

/** How far each update moves towards the new estimate (0..1). */
const BLEND = 0.35;
/** The same for following the exposure of an unlocked camera. */
const FOLLOW = 0.5;
/** Largest exposure change followed, either way. */
const MAX_DRIFT = 4;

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
  private reference: ExposureReference | null = null;

  /** Set aside: the screen is not where it was calibrated (see `suspend`). */
  private suspended = false;

  /** The calibration to apply now, or null to use `color` and `field`. */
  get activeMaps(): CalibrationMaps | null {
    return this.suspended ? null : this.maps;
  }

  /** Set the calibration aside, or use it again; colour is estimated meanwhile. */
  suspend(on: boolean): void {
    this.suspended = on;
  }

  /** The camera moved: its view of the surroundings no longer matches. */
  dropReference(): void {
    this.reference = null;
  }

  /** Whether the colour comes from a calibration (see `setCalibration`). */
  get calibrated(): boolean {
    return this.maps !== null;
  }

  /**
   * Use measured corrections until `reset`. With the camera's exposure
   * locked they stay fixed; otherwise they follow the exposure, in the
   * screen's surroundings (`reference`) where calibration found steady ones.
   */
  setCalibration(
    result: CalibrationResult,
    locked: boolean,
    reference: ExposureReference | null = null,
  ): void {
    this.reference = reference;
    this.maps = {
      white: result.white,
      black: result.black,
      curve: result.curve,
      matrix: result.matrix ?? [1, 0, 0, 0, 1, 0, 0, 0, 1],
      exposure: [1, 1, 1],
    };
    this.locked = locked;
    this.suspended = false;
  }

  /** The camera's exposure was locked or unlocked. */
  setLocked(locked: boolean): void {
    this.locked = locked;
  }

  /** Exposure is being followed, so statistics are wanted often. */
  get following(): boolean {
    return this.activeMaps !== null && !this.locked;
  }

  update(stats: Stats): void {
    const maps = this.activeMaps;
    if (maps) {
      if (!this.locked) this.followExposure(stats, maps);
      return;
    }
    const { width, height, rgba } = stats;
    const img = rgbaToLinear(rgba, width, height);
    const clipped = clippedPixels(stats);
    const inputs = (field: FieldCoeffs): ColorInputs => ({
      clipped,
      bright: stats.max && flatten(rgbaToLinear(stats.max, width, height), field),
      dark: stats.min && flatten(rgbaToLinear(stats.min, width, height), field),
    });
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
   * Unlocked camera: follow its exposure and white balance. Best from the
   * screen's surroundings; without them, only as far as the content proves:
   * nothing on the screen is brighter than its white or darker than its
   * black, so a brighter spot means more exposure and a darker one less.
   * Between those bounds (a grey slide, say) the last value stands.
   */
  private followExposure(stats: Stats, maps: CalibrationMaps): void {
    const view = stats.camera;
    const seen =
      this.reference && view
        ? exposureFrom(this.reference, rgbaToLinear(view.rgba, view.width, view.height))
        : null;
    let target = seen;
    if (!target) {
      const bounds = exposureBounds(rgbaToLinear(stats.rgba, stats.width, stats.height), maps);
      if (!bounds) return;
      const now = luma(...maps.exposure);
      const wanted = Math.max(bounds.lo, Math.min(bounds.hi, now));
      target = maps.exposure.map((e) => (e * wanted) / now) as Exposure;
    }
    const exposure = maps.exposure.map((e, c) => {
      const t = Math.max(1 / MAX_DRIFT, Math.min(MAX_DRIFT, target[c]!));
      return e + (t - e) * FOLLOW;
    }) as Exposure;
    this.maps = { ...maps, exposure };
  }

  /** Forget the calibration and start estimating from the content. */
  reset(): void {
    this.maps = null;
    this.suspended = false;
    this.reference = null;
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

/**
 * What the content proves about the exposure: at least the brightest block
 * over the screen's white there, and at most the darkest over its black. A
 * clipped block reads 1, which is still a valid lower bound. Averages of
 * blocks, not single pixels, so noise does not stretch the bounds.
 */
export function exposureBounds(
  img: RgbImage,
  maps: Pick<CalibrationMaps, 'white' | 'black'>,
): { lo: number; hi: number } | null {
  if (img.width !== maps.white.width || img.height !== maps.white.height) return null;
  const at = (d: Float32Array, p: number) => luma(d[3 * p]!, d[3 * p + 1]!, d[3 * p + 2]!);
  const bright: number[] = [];
  const dark: number[] = [];
  for (let p = 0; p < img.width * img.height; p++) {
    const v = at(img.data, p);
    const w = at(maps.white.data, p);
    const k = at(maps.black.data, p);
    if (w > 1e-3) bright.push(v / w);
    // Without haze the black is all noise and says nothing.
    if (k > 0.008) dark.push(v / k);
  }
  if (bright.length < 16) return null;
  const quantile = (a: number[], q: number) =>
    a.sort((x, y) => x - y)[Math.floor(q * (a.length - 1))]!;
  const lo = quantile(bright, 0.99);
  const hi = dark.length >= 16 ? quantile(dark, 0.02) : Infinity;
  // Contradicting bounds: white is the surer sign (haze changes with the room).
  return { lo, hi: Math.max(lo, hi) };
}
