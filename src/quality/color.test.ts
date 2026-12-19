import { describe, expect, it } from 'vitest';
import {
  applyCorrection,
  castTrust,
  estimateColor,
  linearToSrgb,
  srgbToLinear,
  type RgbImage,
} from './color';

/** A "slide": white background with dark text rows, seen through a cast. */
function slide(cast: [number, number, number], exposure: number, black = 0.02): RgbImage {
  const w = 64;
  const h = 40;
  const data = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const text = y % 8 < 2 && x > 6 && x < 50;
      const v = text ? black : 1;
      for (let c = 0; c < 3; c++) data[3 * (y * w + x) + c] = v * cast[c]! * exposure + black * 0.5;
    }
  }
  return { width: w, height: h, data };
}

describe('srgb conversions', () => {
  it('round-trip', () => {
    for (const v of [0, 0.001, 0.2, 0.5, 1])
      expect(linearToSrgb(srgbToLinear(v))).toBeCloseTo(v, 6);
  });
});

describe('estimateColor', () => {
  it('neutralises a warm cast and stretches a dim white to full white', () => {
    const img = slide([1, 0.85, 0.65], 0.6);
    const c = estimateColor(img);
    const white = applyCorrection(
      c,
      [0.6, 0.6 * 0.85, 0.6 * 0.65].map((v) => v + 0.01) as [number, number, number],
    );
    for (const v of white) expect(v).toBeGreaterThan(0.97);
    expect(Math.max(...white) - Math.min(...white)).toBeLessThan(0.02);
  });

  it('keeps text dark', () => {
    const c = estimateColor(slide([0.9, 0.95, 1], 0.7));
    const text = applyCorrection(c, [
      0.02 * 0.9 * 0.7 + 0.01,
      0.02 * 0.95 * 0.7 + 0.01,
      0.02 * 0.7 + 0.01,
    ]);
    for (const v of text) expect(v).toBeLessThan(0.05);
  });

  it('corrects a strong tungsten-like cast fully (chroma ~35%)', () => {
    const c = estimateColor(slide([1, 0.85, 0.646], 0.65));
    const w = applyCorrection(c, [0.65 + 0.01, 0.65 * 0.85 + 0.01, 0.65 * 0.646 + 0.01]);
    expect(Math.max(...w) - Math.min(...w)).toBeLessThan(0.03);
  });

  it('leaves white balance alone when the bright content is strongly coloured', () => {
    const c = estimateColor(slide([1, 0.3, 0.2], 0.8));
    expect(c.gains).toEqual([1, 1, 1]);
  });

  it('white-balances a flattened white above 1 unless the camera clipped it', () => {
    // Flat-fielding lifts unclipped background above 1; only the camera's
    // own clipping (the mask) says which pixels to distrust.
    const img = slide([1, 0.9, 0.75], 1.15);
    const none = new Uint8Array(img.width * img.height);
    const c = estimateColor(img, { clipped: none });
    expect(c.gains[2] / c.gains[0]).toBeCloseTo(1 / 0.75, 1);
    expect(estimateColor(img, { clipped: none.fill(1) }).gains).toEqual([1, 1, 1]);
  });

  it('keeps dark grey text grey', () => {
    // Text at 12% of white is plausible content, not haze to remove.
    const c = estimateColor(slide([1, 1, 1], 0.8, 0.12));
    const text = 0.12 * 0.8 + 0.06;
    expect(applyCorrection(c, [text, text, text])[0]).toBeGreaterThan(0.08);
  });

  it('removes haze that lifts the darkest content well above black', () => {
    const img = slide([1, 1, 1], 0.6);
    for (let i = 0; i < img.data.length; i++) img.data[i]! += 0.25;
    const c = estimateColor(img);
    expect(c.black).toBeGreaterThan(0.1);
    expect(applyCorrection(c, [0.26, 0.26, 0.26])[0]).toBeLessThan(0.2);
  });

  it('does not lift the blacks of a dark slide by much', () => {
    // Mostly dark grey content with a little white text.
    const w = 32;
    const h = 32;
    const data = new Float32Array(w * h * 3).fill(0.15);
    for (let i = 0; i < 40; i++) data.fill(0.8, i * 3 * 20, i * 3 * 20 + 3);
    const c = estimateColor({ width: w, height: h, data });
    expect(c.black).toBeLessThanOrEqual(c.white * 0.35 + 1e-9);
  });

  it('takes black from the darkest pixels of each block when given them', () => {
    // Averaged, the text is blurred grey; the min filter still sees its ink
    // at 0.1 of white, lifted by haze.
    const img = slide([1, 1, 1], 0.8, 0.3);
    const dark = slide([1, 1, 1], 0.8, 0.12);
    const c = estimateColor(img, { dark });
    const ink = 0.12 * 0.8 + 0.06;
    expect(c.black).toBeCloseTo(ink - 0.03 * c.white, 2);
  });

  it('takes the level of white from the brightest pixel of each block', () => {
    const img = slide([1, 1, 1], 0.6);
    const bright = slide([1, 1, 1], 0.8);
    expect(estimateColor(img, { bright }).white).toBeGreaterThan(estimateColor(img).white + 0.1);
  });
});

describe('castTrust', () => {
  it('trusts casts along the light-source line, warm or cool', () => {
    expect(castTrust(1, 0.85, 0.646)).toBe(1); // tungsten-like
    expect(castTrust(0.6, 0.7, 1)).toBe(1); // a blue screen under warm light
  });

  it('trusts a little green or magenta, not a lot', () => {
    expect(castTrust(0.85, 1, 0.85)).toBe(1);
    expect(castTrust(0.6, 1, 0.6)).toBe(0);
    expect(castTrust(1, 0.6, 1)).toBe(0);
  });

  it('does not trust strongly coloured content', () => {
    expect(castTrust(1, 0.3, 0.2)).toBe(0); // red
    expect(castTrust(1, 1, 0.1)).toBe(0); // yellow
  });
});

describe('applyCorrection', () => {
  it('turns a clipped highlight neutral', () => {
    // Camera clipped green and blue; red alone was below the clip level.
    const c = { gains: [1.8, 1.1, 1] as [number, number, number], black: 0, white: 1 };
    const out = applyCorrection(c, [0.6, 1, 1]);
    expect(Math.min(...out)).toBeGreaterThan(0.99);
  });
});
