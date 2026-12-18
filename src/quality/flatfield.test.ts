import { describe, expect, it } from 'vitest';
import type { RgbImage } from './color';
import { FLAT_FIELD, fitFlatField, flatten } from './flatfield';

const W = 96;
const H = 60;

/** White slide with text rows and a picture, dimmed towards one corner. */
function vignetted(strength: number, background = 0.8): RgbImage {
  const data = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W;
      const v = (y + 0.5) / H;
      const fall = 1 - strength * ((u - 0.3) ** 2 + (v - 0.35) ** 2);
      const text = y % 7 < 2 && x > 8 && x < 60 && y < 40;
      const picture = x > 66 && x < 88 && y > 30 && y < 52;
      const base = text ? 0.03 : picture ? 0.25 : background;
      for (let c = 0; c < 3; c++) data[3 * (y * W + x) + c] = base * fall;
    }
  }
  return { width: W, height: H, data };
}

function whiteSpread(img: RgbImage, ref: RgbImage): number {
  // Max/min over pixels that are background in the reference scene.
  let min = Infinity;
  let max = -Infinity;
  for (let p = 0; p < W * H; p++) {
    if (ref.data[3 * p]! < 0.79) continue;
    min = Math.min(min, img.data[3 * p]!);
    max = Math.max(max, img.data[3 * p]!);
  }
  return max / min;
}

describe('fitFlatField', () => {
  it('evens out strong vignetting on a slide with text and a picture', () => {
    const img = vignetted(0.6);
    const before = whiteSpread(img, vignetted(0));
    const after = whiteSpread(flatten(img, fitFlatField(img)), vignetted(0));
    expect(before).toBeGreaterThan(1.8);
    expect(after).toBeLessThan(1.03);
  });

  it('is (almost) flat for an evenly lit screen', () => {
    const c = fitFlatField(vignetted(0));
    expect(Math.abs(c[0] - 1)).toBeLessThan(0.01);
    for (const k of c.slice(1)) expect(Math.abs(k)).toBeLessThan(0.02);
  });

  it('gives up on a mostly dark screen', () => {
    expect(fitFlatField(vignetted(0.5, 0.03))).toEqual(FLAT_FIELD);
  });
});
