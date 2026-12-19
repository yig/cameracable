import { describe, expect, it } from 'vitest';
import { linearToSrgb } from './color';
import { Enhancer } from './enhancer';
import { evalField } from './flatfield';

const W = 64;
const H = 40;

/**
 * An 8-bit sRGB frame of the screen through a warm cast with a vignette:
 * `content(x, y)` gives the screen's own linear brightness.
 */
function frame(content: (x: number, y: number) => number): Uint8Array {
  const cast = [1, 0.8, 0.6];
  const out = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W - 0.5;
      const v = (y + 0.5) / H - 0.5;
      const vignette = 1 - 0.8 * (u * u + v * v);
      for (let c = 0; c < 3; c++) {
        const lin = 0.7 * content(x, y) * cast[c]! * vignette;
        out[4 * (y * W + x) + c] = Math.round(255 * linearToSrgb(lin));
      }
      out[4 * (y * W + x) + 3] = 255;
    }
  }
  return out;
}

const white = frame(() => 1);
/** A dark slide: mostly near-black with a few bright coloured blocks. */
const darkSlide = frame((x, y) => (x > 10 && x < 30 && y > 10 && y < 20 ? 0.9 : 0.04));
/** The same slide under room light, which lifts everything. */
const hazySlide = frame((x, y) => 0.3 + 0.7 * (x > 10 && x < 30 && y > 10 && y < 20 ? 0.9 : 0.04));

describe('Enhancer.calibrate', () => {
  it('measures white balance and falloff from a white frame', () => {
    const e = new Enhancer();
    expect(e.calibrate(white, W, H)).toBe(true);
    expect(e.calibrated).toBe(true);
    const [r, g, b] = e.color.gains;
    expect(g / r).toBeCloseTo(1 / 0.8, 1);
    expect(b / r).toBeCloseTo(1 / 0.6, 1);
    // The field is darker at the corner than at the centre, like the vignette.
    expect(evalField(e.field, 0, 0)).toBeLessThan(0.9 * evalField(e.field, 0.5, 0.5));
  });

  it('keeps the calibrated white while content changes, but follows black', () => {
    const e = new Enhancer();
    e.calibrate(white, W, H);
    const before = { ...e.color };
    for (let i = 0; i < 5; i++) e.update({ width: W, height: H, rgba: darkSlide });
    expect(e.color.gains).toEqual(before.gains);
    expect(e.color.white).toBe(before.white);
    expect(e.color.black).toBe(0);
    for (let i = 0; i < 10; i++) e.update({ width: W, height: H, rgba: hazySlide });
    expect(e.color.black).toBeGreaterThan(0.05);
  });

  it('forgets the calibration on reset', () => {
    const e = new Enhancer();
    e.calibrate(white, W, H);
    e.reset();
    expect(e.calibrated).toBe(false);
  });
});
