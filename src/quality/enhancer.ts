import {
  NO_CORRECTION,
  blendCorrection,
  estimateColor,
  rgbaToLinear,
  type ColorCorrection,
} from './color';
import { FLAT_FIELD, fitFlatField, flatten, type FieldCoeffs } from './flatfield';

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

  update(rgba: Uint8Array, width: number, height: number): void {
    const img = rgbaToLinear(rgba, width, height);
    // Even out the brightness first, then judge white and black on the result.
    const field = fitFlatField(img);
    const color = estimateColor(flatten(img, field));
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
    this.color = NO_CORRECTION;
    this.field = FLAT_FIELD;
    this.primed = false;
  }
}
