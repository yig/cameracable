import {
  NO_CORRECTION,
  blendCorrection,
  estimateColor,
  rgbaToLinear,
  type ColorCorrection,
} from './color';

/** How far each update moves towards the new estimate (0..1). */
const BLEND = 0.35;

/**
 * Turns periodic statistics of the straightened screen into smoothly
 * changing correction parameters for the color pass.
 */
export class Enhancer {
  color: ColorCorrection = NO_CORRECTION;
  private primed = false;

  update(rgba: Uint8Array, width: number, height: number): void {
    const img = rgbaToLinear(rgba, width, height);
    const target = estimateColor(img);
    // Jump straight to the first estimate, then ease towards later ones.
    this.color = this.primed ? blendCorrection(this.color, target, BLEND) : target;
    this.primed = true;
  }

  reset(): void {
    this.color = NO_CORRECTION;
    this.primed = false;
  }
}
