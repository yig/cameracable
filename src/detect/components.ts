import type { GrayImage } from './image';

export interface Component {
  /** Number of pixels. */
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** Pixel centres on the outer edge (a 4-neighbour is outside the component). */
  boundary: Array<[number, number]>;
}

/**
 * Connected regions (4-connectivity) of pixels at or above `threshold`.
 * Regions smaller than `minArea` pixels are dropped.
 */
export function brightComponents(img: GrayImage, threshold: number, minArea: number): Component[] {
  const { width: w, height: h, data } = img;
  const labels = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  const out: Component[] = [];
  let label = 0;

  for (let start = 0; start < w * h; start++) {
    if (labels[start] !== -1 || data[start]! < threshold) continue;
    // Flood fill.
    let top = 0;
    stack[top++] = start;
    labels[start] = label;
    const pixels: number[] = [];
    while (top > 0) {
      const p = stack[--top]!;
      pixels.push(p);
      const x = p % w;
      const y = (p - x) / w;
      const visit = (q: number) => {
        if (labels[q] === -1 && data[q]! >= threshold) {
          labels[q] = label;
          stack[top++] = q;
        }
      };
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (y > 0) visit(p - w);
      if (y < h - 1) visit(p + w);
    }

    if (pixels.length >= minArea) {
      const c: Component = {
        area: pixels.length,
        minX: w,
        minY: h,
        maxX: 0,
        maxY: 0,
        boundary: [],
      };
      for (const p of pixels) {
        const x = p % w;
        const y = (p - x) / w;
        c.minX = Math.min(c.minX, x);
        c.maxX = Math.max(c.maxX, x);
        c.minY = Math.min(c.minY, y);
        c.maxY = Math.max(c.maxY, y);
        const edge =
          x === 0 ||
          y === 0 ||
          x === w - 1 ||
          y === h - 1 ||
          labels[p - 1] !== label ||
          labels[p + 1] !== label ||
          labels[p - w] !== label ||
          labels[p + w] !== label;
        if (edge) c.boundary.push([x + 0.5, y + 0.5]);
      }
      out.push(c);
    }
    label++;
  }
  return out;
}
