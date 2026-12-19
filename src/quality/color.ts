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

/** Optional extra statistics for `estimateColor`. */
export interface ColorInputs {
  /**
   * Pixels where the camera saturated a channel. Pass it when the images
   * have been flat-fielded, since flattening lifts unclipped pixels above 1
   * and hides which ones were clipped. Without it, pixels with a channel
   * near 1 count as clipped.
   */
  clipped?: Uint8Array;
  /** Brightest pixel of each block (max filter, whole colours). */
  bright?: RgbImage;
  /** Darkest pixel of each block (min filter, whole colours). */
  dark?: RgbImage;
}

/**
 * White balance and levels for a screen image, roughly as a camera does it.
 *
 * White: screens mostly show a white (or light) background, so it is the
 * mean colour of the brightest unclipped pixels. Clipped pixels say nothing
 * about the colour of white; choosing the bright band only among unclipped
 * ones also keeps it from being just the near-whites tinted away from the
 * channel that clips first. With `bright` (a max filter) text-filled areas
 * still show their background instead of a grey average.
 *
 * Like a camera's auto white balance, the correction is trusted only for
 * casts real lighting produces: anywhere along the blue–orange line of
 * light sources (the Planckian locus), but only a little towards green or
 * magenta. Bright content outside that is probably genuinely coloured (a
 * full-screen photo, a coloured slide), and the balance is left alone.
 *
 * Black: haze (room light on the screen, camera flare) lifts everything by
 * a similar amount. It cannot be told apart from content that is really
 * dark grey, as slide text often is, so only darkness beyond an allowance
 * counts as haze. With `dark` (a min filter) the darkest content is the real
 * colour of text strokes, so the allowance is small; in an averaged image
 * text is blurred into grey and the allowance must be large.
 */
export function estimateColor(img: RgbImage, inputs: ColorInputs = {}): ColorCorrection {
  const n = img.width * img.height;
  if (n === 0) return NO_CORRECTION;
  const lum = lumaOf(img);
  const sorted = Float32Array.from(lum).sort();
  const pct = (q: number) => sorted[Math.min(n - 1, Math.floor(q * (n - 1)))]!;
  const darkest = inputs.dark
    ? ([percentile(lumaOf(inputs.dark), 0.01), DARK_ALLOWANCE] as const)
    : ([pct(0.001), AVERAGE_ALLOWANCE] as const);
  const black = (white: number) => hazeLevel(darkest[0], white, darkest[1]);

  // The colour of white comes from averaged blocks, where noise and colour
  // fringes at edges average out; the max filter's brightest pixel, chosen
  // by luma, leans towards green and towards fringes.
  const src = img;
  const srcLum = lum;
  const clipped = inputs.clipped;
  const isClipped = clipped
    ? (p: number) => clipped[p] !== 0
    : (p: number) => Math.max(src.data[3 * p]!, src.data[3 * p + 1]!, src.data[3 * p + 2]!) > 0.995;

  // Brightest 10% of the unclipped pixels.
  const open: number[] = [];
  for (let p = 0; p < n; p++) if (!isClipped(p)) open.push(srcLum[p]!);
  open.sort((a, b) => a - b);
  const cut = open.length > 0 ? open[Math.floor(0.9 * (open.length - 1))]! : Infinity;
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let p = 0; p < n; p++) {
    if (srcLum[p]! < cut || isClipped(p)) continue;
    r += src.data[3 * p]!;
    g += src.data[3 * p + 1]!;
    b += src.data[3 * p + 2]!;
    count++;
  }
  // Too few unclipped bright pixels to judge the colour of white.
  if (count < Math.max(4, 0.01 * n) || r <= 0 || g <= 0 || b <= 0) {
    const white = Math.max(0.3, pct(0.99));
    return { gains: [1, 1, 1], black: black(white), white };
  }
  r /= count;
  g /= count;
  b /= count;

  const trust = castTrust(r, g, b);
  const maxC = Math.max(r, g, b);
  const gains = [r, g, b].map((c) => 1 + trust * (maxC / c - 1)) as [number, number, number];
  let level = luma(r * gains[0], g * gains[1], b * gains[2]);
  if (inputs.bright) {
    // The level of white from the max filter: text-filled blocks still show
    // their background, so text does not drag white down into grey.
    const lit: number[] = [];
    for (let p = 0; p < n; p++) {
      if (isClipped(p)) continue;
      const d = inputs.bright.data;
      lit.push(luma(d[3 * p]! * gains[0], d[3 * p + 1]! * gains[1], d[3 * p + 2]! * gains[2]));
    }
    lit.sort((x, y) => x - y);
    const top = lit.slice(Math.floor(0.9 * (lit.length - 1)));
    if (top.length > 0) level = top.reduce((x, y) => x + y, 0) / top.length;
  }
  const white = Math.max(0.3, level);
  return { gains, black: black(white), white };
}

/**
 * How far to trust a measured white of colour (r, g, b) as a lighting cast.
 * In log chromaticity (ln R/G, ln B/G) of linear sRGB, the Planckian locus
 * is close to a straight line through neutral with direction TEMPERATURE;
 * TINT is perpendicular (positive is magenta, negative green). A cast
 * inside an ellipse a lot longer along the locus than across it is
 * trusted fully, and trust fades out by 1.6 times that.
 */
export function castTrust(r: number, g: number, b: number): number {
  const u = Math.log(r / g);
  const v = Math.log(b / g);
  const t = TEMPERATURE[0] * u + TEMPERATURE[1] * v;
  const n = TINT[0] * u + TINT[1] * v;
  const e = Math.hypot(t / MAX_TEMPERATURE, n / MAX_TINT);
  return 1 - smoothstep(1, 1.6, e);
}

const TEMPERATURE = [-0.522, 0.853] as const;
const TINT = [0.853, 0.522] as const;
/** About a 2700 K light seen by a camera balanced for daylight. */
const MAX_TEMPERATURE = 0.9;
/** Typical of fluorescent and LED lighting. */
const MAX_TINT = 0.3;

/** Haze allowance (fraction of white) for the darkest pixels of each block. */
const DARK_ALLOWANCE = 0.03;
/** Allowance for the darkest averaged pixels, where text is blurred grey. */
const AVERAGE_ALLOWANCE = 0.15;

function hazeLevel(darkest: number, white: number, allowance: number): number {
  // Never lift more than a third of the range: dark slides must stay dark.
  return Math.max(0, Math.min(darkest - allowance * white, white * 0.35));
}

function lumaOf(img: RgbImage): Float32Array {
  const n = img.width * img.height;
  const out = new Float32Array(n);
  for (let p = 0; p < n; p++)
    out[p] = luma(img.data[3 * p]!, img.data[3 * p + 1]!, img.data[3 * p + 2]!);
  return out;
}

function percentile(values: Float32Array, q: number): number {
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))] ?? 0;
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

/**
 * Apply a correction to one linear colour (mirrors the color shader). Gains
 * are at least 1 and the camera clips at 1, so after the gains every
 * channel is capped at 1, as raw converters do: a clipped highlight comes
 * out neutral instead of tinted by the channels that did not clip.
 */
export function applyCorrection(
  c: ColorCorrection,
  rgb: [number, number, number],
): [number, number, number] {
  const out = rgb.map((v, i) => (Math.min(1, v * c.gains[i]!) - c.black) / (c.white - c.black));
  return out.map((v) => Math.max(0, Math.min(1, v))) as [number, number, number];
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}
