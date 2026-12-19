/**
 * Image statistics and colour correction parameters, computed on the CPU
 * from a small downsampled copy of the straightened screen. All maths is in
 * linear light.
 */

/** Linear-light RGB image, 3 floats per pixel, row 0 at the top. */
export interface RgbImage {
  width: number;
  height: number;
  data: Float32Array;
}

export interface ColorCorrection {
  /** Per-channel multipliers that make the screen's white neutral. */
  gains: [number, number, number];
  /** Linear levels mapped to black and white (after gains). */
  black: number;
  white: number;
}

export const NO_CORRECTION: ColorCorrection = { gains: [1, 1, 1], black: 0, white: 1 };

export function srgbToLinear(v: number): number {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(v: number): number {
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

const LUT = Float32Array.from({ length: 256 }, (_, i) => srgbToLinear(i / 255));

/** RGBA bytes (sRGB) to a linear RGB image. */
export function rgbaToLinear(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): RgbImage {
  const data = new Float32Array(width * height * 3);
  for (let i = 0, j = 0; j < data.length; i += 4, j += 3) {
    data[j] = LUT[rgba[i]!]!;
    data[j + 1] = LUT[rgba[i + 1]!]!;
    data[j + 2] = LUT[rgba[i + 2]!]!;
  }
  return { width, height, data };
}

export const luma = (r: number, g: number, b: number): number =>
  0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * White balance and levels for a screen image.
 *
 * Screens mostly show a white (or light) background, so the white point is
 * the mean colour of the brightest pixels. If those are strongly coloured
 * (a full-screen photo or coloured slide) the white balance is left neutral
 * rather than guessed.
 *
 * The black level removes haze (room light on the screen, camera flare),
 * which lifts everything by a similar amount. It cannot be told apart from
 * dark content that is really dark grey, as slide text often is, so only
 * darkness beyond `GREY_ALLOWANCE` of white counts as haze. The darkest
 * pixels give it, not a percentile of all of them: in the small statistics
 * image, text is blurred into grey and would look like haze.
 *
 * `clipped` marks pixels where the camera saturated a channel. Pass it when
 * `img` has been flat-fielded, since flattening lifts unclipped pixels
 * above 1 and hides which ones were clipped. Without it, pixels with a
 * channel near 1 count as clipped. Clipped pixels say nothing about the
 * colour of white, and choosing the bright band only among unclipped pixels
 * keeps the band from being just the few near-whites tinted away from the
 * channel that clips first.
 */
export function estimateColor(img: RgbImage, clipped?: Uint8Array): ColorCorrection {
  const n = img.width * img.height;
  if (n === 0) return NO_CORRECTION;
  const lum = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    lum[p] = luma(img.data[3 * p]!, img.data[3 * p + 1]!, img.data[3 * p + 2]!);
  }
  const sorted = Float32Array.from(lum).sort();
  const pct = (q: number) => sorted[Math.min(n - 1, Math.floor(q * (n - 1)))]!;
  const isClipped = clipped
    ? (p: number) => clipped[p] !== 0
    : (p: number) => Math.max(img.data[3 * p]!, img.data[3 * p + 1]!, img.data[3 * p + 2]!) > 0.995;

  // Brightest 10% of the unclipped pixels.
  const open: number[] = [];
  for (let p = 0; p < n; p++) if (!isClipped(p)) open.push(lum[p]!);
  open.sort((a, b) => a - b);
  const cut = open.length > 0 ? open[Math.floor(0.9 * (open.length - 1))]! : Infinity;
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let p = 0; p < n; p++) {
    if (lum[p]! < cut || isClipped(p)) continue;
    r += img.data[3 * p]!;
    g += img.data[3 * p + 1]!;
    b += img.data[3 * p + 2]!;
    count++;
  }
  // Too few unclipped bright pixels to judge the colour of white.
  if (count < Math.max(4, 0.01 * n)) {
    return {
      gains: [1, 1, 1],
      black: hazeLevel(pct(0.001), pct(0.99)),
      white: Math.max(0.3, pct(0.99)),
    };
  }
  r /= count;
  g /= count;
  b /= count;

  const maxC = Math.max(r, g, b);
  const chroma = maxC > 0 ? (maxC - Math.min(r, g, b)) / maxC : 0;
  // A real white under a coloured cast rarely exceeds ~35% chroma; beyond
  // ~55% the bright content is probably genuinely coloured. Fade between
  // the two so noise near the boundary cannot make the balance flip.
  const trust = 1 - smoothstep(0.35, 0.55, chroma);
  let gains: [number, number, number] = [1, 1, 1];
  if (trust > 0 && r > 0 && g > 0 && b > 0) {
    gains = [r, g, b].map((c) => 1 + trust * (maxC / c - 1)) as [number, number, number];
  }
  const white = Math.max(0.3, luma(r * gains[0], g * gains[1], b * gains[2]));
  return { gains, black: hazeLevel(pct(0.001), white), white };
}

/** How dark, as a fraction of white, the darkest content may plausibly be. */
const GREY_ALLOWANCE = 0.15;

function hazeLevel(darkest: number, white: number): number {
  // Never lift more than a third of the range: dark slides must stay dark.
  return Math.max(0, Math.min(darkest - GREY_ALLOWANCE * white, white * 0.35));
}

/** Exponential smoothing between corrections, so changes never flicker. */
export function blendCorrection(
  prev: ColorCorrection,
  next: ColorCorrection,
  t: number,
): ColorCorrection {
  const mix = (a: number, b: number) => a + (b - a) * t;
  return {
    gains: [
      mix(prev.gains[0], next.gains[0]),
      mix(prev.gains[1], next.gains[1]),
      mix(prev.gains[2], next.gains[2]),
    ],
    black: mix(prev.black, next.black),
    white: mix(prev.white, next.white),
  };
}

/** Apply a correction to one linear colour (mirrors the color shader). */
export function applyCorrection(
  c: ColorCorrection,
  rgb: [number, number, number],
): [number, number, number] {
  const out = rgb.map((v, i) => (v * c.gains[i]! - c.black) / (c.white - c.black));
  return out.map((v) => Math.max(0, Math.min(1, v))) as [number, number, number];
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}
