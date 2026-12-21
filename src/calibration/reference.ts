/**
 * Following the camera's exposure and white balance in the screen's
 * surroundings (issue #53). Phones often cannot lock them, and the screen's
 * own content says little about them: a dark slide looks like a darker
 * camera. The desk and wall around the screen do not change with the slide,
 * apart from the light the screen throws on them, so calibration finds the
 * spots there whose brightness stays the same through all its patterns.
 * Pure: images in, numbers out.
 */
import { luma, type RgbImage } from '../quality/color';
import type { Quad } from '../geometry/homography';

/** Exposure per colour channel, relative to the calibration's. */
export type Exposure = [number, number, number];

export interface ExposureReference {
  width: number;
  height: number;
  /** Pixels of the camera view to compare. */
  pixels: number[];
  /** Their linear RGB at exposure 1, interleaved. */
  values: Float32Array;
}

/** Fewer steady spots than this are not trusted. */
const MIN_PIXELS = 40;
/** How much a spot's brightness may vary between patterns (max / min − 1). */
const MAX_SPREAD = 0.1;
/** Darkest usable brightness (linear): below it 8-bit steps are too coarse. */
const MIN_LEVEL = 0.004;
/** Brightest usable reading (linear): above it the camera may be clipping. */
const MAX_LEVEL = 0.85;

/**
 * Find the steady spots. `views[k]` are linear images of the whole camera
 * frame during phase k, `exposures[k]` the exposure fitted for that phase
 * (see `fitExposures`), `quad` the screen (normalized video coordinates).
 * Null when too little of the surroundings is in view, or none of it holds
 * still.
 */
export function buildReference(
  views: RgbImage[][],
  exposures: number[],
  quad: Quad,
): ExposureReference | null {
  const phases = exposures
    .map((e, k) => ({ e, imgs: views[k] ?? [] }))
    .filter((p) => p.imgs.length);
  const first = phases[0]?.imgs[0];
  if (!first || phases.length < 4) return null;
  const { width, height } = first;
  // Keep clear of the screen's bezel and the glow right around it.
  const cx = quad.reduce((s, p) => s + p[0], 0) / 4;
  const cy = quad.reduce((s, p) => s + p[1], 0) / 4;
  const outer = quad.map(([x, y]) => [cx + 1.15 * (x - cx), cy + 1.15 * (y - cy)] as const);
  const pixels: number[] = [];
  const values: number[] = [];
  for (let p = 0; p < width * height; p++) {
    const u = ((p % width) + 0.5) / width;
    const v = (Math.floor(p / width) + 0.5) / height;
    if (insideConvex(outer, u, v)) continue;
    const mean = [0, 0, 0];
    let lo = Infinity;
    let hi = 0;
    let clipped = false;
    for (const { e, imgs } of phases) {
      const c = [0, 0, 0];
      for (const img of imgs) {
        for (let i = 0; i < 3; i++) {
          const x = img.data[3 * p + i]!;
          if (x > MAX_LEVEL) clipped = true;
          c[i]! += x / imgs.length / e;
        }
      }
      const y = luma(c[0]!, c[1]!, c[2]!);
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
      for (let i = 0; i < 3; i++) mean[i]! += c[i]! / phases.length;
    }
    if (clipped || lo < MIN_LEVEL || hi > (1 + MAX_SPREAD) * lo) continue;
    pixels.push(p);
    values.push(...mean);
  }
  if (pixels.length < MIN_PIXELS) return null;
  return { width, height, pixels, values: Float32Array.from(values) };
}

/**
 * The camera's exposure now, from a view of the same size: the median ratio
 * over the reference spots, per channel. Null if they no longer agree with
 * each other (the camera moved, or something is in front of them).
 */
export function exposureFrom(ref: ExposureReference, view: RgbImage): Exposure | null {
  if (view.width !== ref.width || view.height !== ref.height) return null;
  const ratios: number[][] = [[], [], []];
  ref.pixels.forEach((p, k) => {
    const c = [0, 1, 2].map((i) => view.data[3 * p + i]!);
    if (Math.max(...c) > MAX_LEVEL) return;
    for (let i = 0; i < 3; i++) ratios[i]!.push(c[i]! / Math.max(1e-4, ref.values[3 * k + i]!));
  });
  if (ratios[0]!.length < ref.pixels.length / 2) return null;
  const out: number[] = [];
  for (const r of ratios) {
    r.sort((a, b) => a - b);
    const at = (q: number) => r[Math.floor(q * (r.length - 1))]!;
    if (at(0.5) <= 0 || at(0.75) - at(0.25) > 0.3 * at(0.5)) return null;
    out.push(at(0.5));
  }
  return out as Exposure;
}

function insideConvex(poly: (readonly [number, number])[], x: number, y: number): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i]!;
    const [bx, by] = poly[(i + 1) % poly.length]!;
    const s = Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax));
    if (s !== 0 && sign !== 0 && s !== sign) return false;
    if (s !== 0) sign = s;
  }
  return true;
}
