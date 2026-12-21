import { describe, expect, it } from 'vitest';
import { srgbToLinear, type RgbImage } from '../quality/color';
import {
  applyCurve,
  buildCalibration,
  classify,
  erf,
  fitEdge,
  measureBlur,
  normalized,
  templates,
} from './measure';
import { colorAt, phases, type Phase } from './patterns';

const W = 64;
const H = 36;
const ASPECT = 16 / 9;

/**
 * A simulated camera: vignette and a warm cast, haze that is stronger on
 * the left, a tone curve, a little extra saturation, and an exposure per
 * frame.
 */
function camera(phase: Phase, exposure: number, w = W, h = H): RgbImage {
  const data = new Float32Array(w * h * 3);
  const cast = [1, 0.9, 0.75];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const v = (y + 0.5) / h;
      const s = colorAt(phase, u, v, ASPECT).map(srgbToLinear);
      const sat = s.map((c, i) => c + 0.15 * (c - (s[0]! + s[1]! + s[2]!) / 3) * (i === 0 ? 1 : 1));
      const vignette = 1 - 0.5 * ((u - 0.5) ** 2 + (v - 0.5) ** 2);
      const haze = 0.04 + 0.05 * (1 - u);
      for (let c = 0; c < 3; c++) {
        const tone = Math.pow(Math.max(0, sat[c]!), 0.8);
        data[3 * (y * w + x) + c] =
          exposure * (0.85 * vignette * cast[c]! * tone + haze * cast[c]!);
      }
    }
  }
  return { width: w, height: h, data };
}

function allSamples(): RgbImage[][] {
  return phases(ASPECT).map((p, i) => [
    camera(p, 1 + 0.08 * Math.sin(i)),
    camera(p, 1 + 0.08 * Math.sin(i)),
  ]);
}

describe('classify', () => {
  it('recognizes every phase from a camera image', () => {
    const tpl = templates(W, H, ASPECT);
    phases(ASPECT).forEach((p, i) => expect(classify(camera(p, 0.9), tpl)).toBe(i));
  });

  it('rejects a frame caught between two phases', () => {
    const tpl = templates(W, H, ASPECT);
    const [, a, , b] = phases(ASPECT);
    const ia = camera(a!, 1);
    const ib = camera(b!, 1);
    // Rolling shutter: top half of one phase, bottom half of another.
    const mixed = {
      ...ia,
      data: Float32Array.from(ia.data, (v, i) => (i < ia.data.length / 2 ? v : ib.data[i]!)),
    };
    expect(classify(mixed, tpl)).toBeNull();
  });
});

describe('buildCalibration', () => {
  const cal = buildCalibration(allSamples(), ASPECT)!;

  it('divides out each phase’s exposure', () => {
    // Exposure of phase i was 1 + 0.08 sin(i); relative to the windows' mean.
    const truth = [0, 1, 2, 3, 4, 5, 6].map((i) => 1 + 0.08 * Math.sin(i));
    const mean = Math.exp(truth.slice(1).reduce((s, e) => s + Math.log(e), 0) / 6);
    cal.exposures.forEach((e, i) => expect(e).toBeCloseTo(truth[i]! / mean, 2));
  });

  it('measures haze per location, stronger on the left', () => {
    const k = (x: number) => cal.black.data[3 * (18 * W + x) + 1]!;
    expect(k(4)).toBeGreaterThan(k(W - 5) + 0.02);
  });

  it('makes the screen’s colours come out right after the maps, curve and matrix', () => {
    const colorsPhase = phases(ASPECT).find((p) => p.name === 'colors')!;
    const img = normalized(camera(colorsPhase, 1 + 0.08 * Math.sin(8)), cal.white, cal.black);
    // Middle of the red patch (top left) and the cyan one (bottom left).
    for (const [x, y, truth] of [
      [8, 9, [1, 0, 0]],
      [8, 27, [0, 1, 1]],
    ] as const) {
      const p = 3 * (y * W + x);
      const curved = [0, 1, 2].map((c) => applyCurve(cal.curve!, c, img.data[p + c]!));
      const m = cal.matrix!;
      const out = [0, 1, 2].map(
        (r) => m[3 * r]! * curved[0]! + m[3 * r + 1]! * curved[1]! + m[3 * r + 2]! * curved[2]!,
      );
      out.forEach((v, c) => expect(Math.abs(v - truth[c]!)).toBeLessThan(0.12));
    }
  });

  it('linearizes the camera’s tone curve', () => {
    // The camera raised levels to the power 0.8; the curve undoes it.
    const mid = applyCurve(cal.curve!, 1, Math.pow(0.2, 0.8));
    expect(mid).toBeCloseTo(0.2, 1);
  });

  it('needs the white and window phases', () => {
    const s = allSamples();
    s[2] = [];
    expect(buildCalibration(s, ASPECT)).toBeNull();
  });
});

describe('blur', () => {
  it('erf matches known values', () => {
    expect(erf(0)).toBeCloseTo(0, 6);
    expect(erf(1)).toBeCloseTo(0.8427, 4);
    expect(erf(-2)).toBeCloseTo(-0.9953, 4);
  });

  it('fits the width of a blurred edge', () => {
    const samples: [number, number][] = [];
    for (let d = -12; d <= 12; d += 0.1)
      samples.push([d, 0.1 + 0.8 * 0.5 * (1 - erf((d - 1) / (1.7 * Math.SQRT2)))]);
    expect(fitEdge(samples)).toBeCloseTo(1.7, 1);
  });

  it.each([
    [640, 360],
    [360, 640],
    [300, 640],
    [640, 480],
  ])('measures the blur of the squares pattern on a %i×%i screen', (w, h) => {
    const sq = phases(w / h).find((p) => p.name === 'squares')!;
    // Render with 4× supersampling, then blur with σ = 2 px.
    const sharp = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let k = 0; k < 16; k++) {
          const u = (x + ((k % 4) + 0.5) / 4) / w;
          const v = (y + (Math.floor(k / 4) + 0.5) / 4) / h;
          s += colorAt(sq, u, v, w / h)[0];
        }
        sharp[y * w + x] = 0.05 + 0.8 * (s / 16);
      }
    }
    const blurred = blur(blur(sharp, w, h, 2, 1, 0), w, h, 2, 0, 1);
    expect(measureBlur(blurred, w, h)).toBeCloseTo(2, 0);
  });
});

function blur(
  img: Float32Array,
  w: number,
  h: number,
  sigma: number,
  dx: number,
  dy: number,
): Float32Array {
  const r = Math.ceil(3 * sigma);
  const k = Array.from({ length: 2 * r + 1 }, (_, i) =>
    Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)),
  );
  const ks = k.reduce((a, b) => a + b, 0);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) {
        const xx = Math.min(w - 1, Math.max(0, x + i * dx));
        const yy = Math.min(h - 1, Math.max(0, y + i * dy));
        s += k[i + r]! * img[yy * w + xx]!;
      }
      out[y * w + x] = s / ks;
    }
  }
  return out;
}
