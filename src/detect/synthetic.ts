/**
 * Synthetic camera frames with a known screen, for tests and evaluation.
 * Everything is deterministic (seeded noise).
 */
import { apply, invert, squareToQuad, type Quad } from '../geometry/homography';
import { boxBlur, createGray, type GrayImage } from './image';

export interface SceneOptions {
  width: number;
  height: number;
  /** Screen corners in pixels, TL TR BR BL. */
  screen: Quad;
  background?: number;
  /** A desk or floor: rows from this fraction of the height down use another level. */
  floor?: [number, number];
  screenLevel?: number;
  /** Dark rectangles in screen (unit-square) coordinates: [u0, v0, u1, v1]. */
  content?: Array<[number, number, number, number]>;
  contentLevel?: number;
  /** Corner radius as a fraction of the screen's shorter side (unit square). */
  cornerRadius?: number;
  /** Bright distractors in pixels: [x0, y0, x1, y1, level]. */
  distractors?: Array<[number, number, number, number, number]>;
  /** Width of a dark bezel around the screen, in unit-square fraction. */
  bezel?: number;
  /** Camera notch cut into the top edge: [u0, u1, depth] in unit-square fractions. */
  notch?: [number, number, number];
  /** Box-blur radius applied after rendering (defocus), in pixels. */
  blur?: number;
  noise?: number;
  seed?: number;
  /** Supersampling factor per axis for anti-aliased edges. */
  samples?: number;
}

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function renderScene(o: SceneOptions): GrayImage {
  const img = createGray(o.width, o.height);
  const bg = o.background ?? 30;
  const level = o.screenLevel ?? 220;
  const contentLevel = o.contentLevel ?? 40;
  const s = o.samples ?? 4;
  const radius = o.cornerRadius ?? 0;
  const bezel = o.bezel ?? 0;
  const toScreen = squareToQuad(o.screen);
  if (!toScreen) throw new Error('degenerate screen');
  const inv = invert(toScreen);
  if (!inv) throw new Error('degenerate screen');
  const rand = rng(o.seed ?? 1);
  const noise = o.noise ?? 4;

  const shade = (x: number, y: number): number => {
    for (const [x0, y0, x1, y1, l] of o.distractors ?? []) {
      if (x >= x0 && x < x1 && y >= y0 && y < y1) return l;
    }
    const [u, v] = apply(inv, [x, y]);
    const b = bezel;
    if (u < -b || u > 1 + b || v < -b || v > 1 + b) {
      return o.floor && y >= o.floor[0] * o.height ? o.floor[1] : bg;
    }
    if (u < 0 || u > 1 || v < 0 || v > 1) return 8; // bezel
    if (radius > 0 && outsideRoundedCorner(u, v, radius)) return b > 0 ? 8 : bg;
    if (o.notch && u > o.notch[0] && u < o.notch[1] && v < o.notch[2]) return b > 0 ? 8 : bg;
    for (const [u0, v0, u1, v1] of o.content ?? []) {
      if (u >= u0 && u < u1 && v >= v0 && v < v1) return contentLevel;
    }
    return level;
  };

  for (let y = 0; y < o.height; y++) {
    for (let x = 0; x < o.width; x++) {
      let acc = 0;
      for (let j = 0; j < s; j++) {
        for (let i = 0; i < s; i++) {
          acc += shade(x + (i + 0.5) / s, y + (j + 0.5) / s);
        }
      }
      const v = acc / (s * s) + (rand() - 0.5) * 2 * noise;
      img.data[y * o.width + x] = Math.max(0, Math.min(255, Math.round(v)));
    }
  }
  return o.blur ? boxBlur(img, o.blur) : img;
}

function outsideRoundedCorner(u: number, v: number, r: number): boolean {
  const cx = u < r ? r : u > 1 - r ? 1 - r : u;
  const cy = v < r ? r : v > 1 - r ? 1 - r : v;
  return (u - cx) ** 2 + (v - cy) ** 2 > r * r;
}

/** Largest distance between corresponding corners, in the units given. */
export function cornerError(a: Quad, b: Quad, sx = 1, sy = 1): number {
  return Math.max(...a.map((p, i) => Math.hypot((p[0] - b[i]![0]) * sx, (p[1] - b[i]![1]) * sy)));
}
