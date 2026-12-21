import { describe, expect, it } from 'vitest';
import { linearToSrgb } from './color';
import type { CalibrationResult } from '../calibration/measure';
import { Enhancer, type Stats } from './enhancer';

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

/** A dark slide: mostly near-black with a few bright coloured blocks. */
const darkSlide = frame((x, y) => (x > 10 && x < 30 && y > 10 && y < 20 ? 0.9 : 0.04));

/** A calibration whose white map reads `level` everywhere, black 0.02. */
function calibration(level: number): CalibrationResult {
  const img = (v: number) => ({ width: W, height: H, data: new Float32Array(W * H * 3).fill(v) });
  return {
    white: img(level),
    black: img(0.02),
    curve: null,
    matrix: null,
    blur: null,
    exposures: [],
  };
}

/** An even frame at linear level `v`, with matching min and max images. */
function even(v: number): Stats {
  const rgba = new Uint8Array(W * H * 4);
  for (let p = 0; p < W * H; p++) {
    rgba.fill(Math.round(255 * linearToSrgb(v)), 4 * p, 4 * p + 3);
    rgba[4 * p + 3] = 0;
  }
  return { width: W, height: H, rgba, min: rgba, max: rgba };
}

describe('Enhancer.setCalibration', () => {
  it('uses the measured maps, fixed while the camera is locked', () => {
    const e = new Enhancer();
    e.setCalibration(calibration(0.5), true);
    expect(e.calibrated).toBe(true);
    expect(e.maps!.matrix).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const before = e.maps;
    for (let i = 0; i < 5; i++) e.update({ width: W, height: H, rgba: darkSlide });
    for (let i = 0; i < 5; i++) e.update(even(0.8));
    expect(e.maps).toBe(before);
    expect(e.maps!.exposure).toEqual([1, 1, 1]);
  });

  it('follows exposure through the brightest content when unlocked', () => {
    const e = new Enhancer();
    e.setCalibration(calibration(0.5), false);
    // The camera brightened: white now reads 0.75 (1.5×).
    for (let i = 0; i < 30; i++) e.update(even(0.75));
    for (const x of e.maps!.exposure) expect(x).toBeCloseTo(1.5, 1);
  });

  it('does not take a dark or grey slide for a darker camera', () => {
    const e = new Enhancer();
    e.setCalibration(calibration(0.5), false);
    // Black with haze (0.02), and mid grey: both possible at exposure 1.
    for (let i = 0; i < 30; i++) e.update(even(0.02));
    for (const x of e.maps!.exposure) expect(x).toBeCloseTo(1, 1);
    for (let i = 0; i < 30; i++) e.update(even(0.2));
    for (const x of e.maps!.exposure) expect(x).toBeCloseTo(1, 1);
  });

  it('sees a darker camera when black gets darker than its black', () => {
    const e = new Enhancer();
    e.setCalibration(calibration(0.5), false);
    for (let i = 0; i < 30; i++) e.update(even(0.01));
    for (const x of e.maps!.exposure) expect(x).toBeCloseTo(0.5, 1);
  });

  it('sets the calibration aside and takes it up again', () => {
    const e = new Enhancer();
    e.setCalibration(calibration(0.5), true);
    e.suspend(true);
    expect(e.calibrated).toBe(true);
    expect(e.activeMaps).toBeNull();
    e.update({ width: W, height: H, rgba: darkSlide });
    e.suspend(false);
    expect(e.activeMaps).toBe(e.maps);
  });

  it('forgets the calibration on reset', () => {
    const e = new Enhancer();
    e.setCalibration(calibration(0.5), true);
    e.reset();
    expect(e.calibrated).toBe(false);
    expect(e.maps).toBeNull();
  });
});
