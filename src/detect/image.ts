/** A single-channel 8-bit image, row-major, row 0 at the top. */
export interface GrayImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export function createGray(width: number, height: number): GrayImage {
  return { width, height, data: new Uint8Array(width * height) };
}

/** RGBA bytes (e.g. from getImageData) to luma (Rec. 601 weights). */
export function rgbaToGray(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): GrayImage {
  const out = createGray(width, height);
  for (let i = 0, j = 0; j < out.data.length; i += 4, j++) {
    out.data[j] = (rgba[i]! * 77 + rgba[i + 1]! * 150 + rgba[i + 2]! * 29) >> 8;
  }
  return out;
}

/** Separable box blur with the given radius (edges clamped). */
export function boxBlur(img: GrayImage, radius: number): GrayImage {
  if (radius <= 0) return img;
  const { width: w, height: h } = img;
  const tmp = new Float32Array(w * h);
  const out = createGray(w, h);
  const n = 2 * radius + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -radius; k <= radius; k++) {
        s += img.data[row + Math.min(w - 1, Math.max(0, x + k))]!;
      }
      tmp[row + x] = s / n;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -radius; k <= radius; k++) {
        s += tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x]!;
      }
      out.data[y * w + x] = Math.round(s / n);
    }
  }
  return out;
}

export function histogram(img: GrayImage): Uint32Array {
  const hist = new Uint32Array(256);
  for (const v of img.data) hist[v]!++;
  return hist;
}

/** Otsu's threshold: the level that best separates dark from bright pixels. */
export function otsuThreshold(hist: Uint32Array): number {
  let total = 0;
  let sum = 0;
  for (let i = 0; i < 256; i++) {
    total += hist[i]!;
    sum += i * hist[i]!;
  }
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let bestVar = -1;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]!;
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t]!;
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > bestVar) {
      bestVar = v;
      best = t;
    }
  }
  return best;
}

/** Mean value inside a convex polygon (pixel centres), or NaN if empty. */
export function meanInPolygon(
  img: GrayImage,
  poly: ReadonlyArray<readonly [number, number]>,
): number {
  const { sum, count } = sumInPolygon(img, poly);
  return count > 0 ? sum / count : NaN;
}

/** Sum and count of pixel values whose centres fall inside a convex polygon. */
export function sumInPolygon(
  img: GrayImage,
  poly: ReadonlyArray<readonly [number, number]>,
): { sum: number; count: number } {
  let sum = 0;
  let count = 0;
  forEachInPolygon(img, poly, (v) => {
    sum += v;
    count++;
  });
  return { sum, count };
}

/** Call `fn` with each pixel value whose centre falls inside a convex polygon. */
export function forEachInPolygon(
  img: GrayImage,
  poly: ReadonlyArray<readonly [number, number]>,
  fn: (value: number) => void,
): void {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of poly) {
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const y0 = Math.max(0, Math.ceil(minY - 0.5));
  const y1 = Math.min(img.height - 1, Math.floor(maxY - 0.5));
  for (let y = y0; y <= y1; y++) {
    const cy = y + 0.5;
    let xMin = Infinity;
    let xMax = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      const [ax, ay] = poly[i]!;
      const [bx, by] = poly[(i + 1) % poly.length]!;
      if ((ay <= cy && by > cy) || (by <= cy && ay > cy)) {
        const x = ax + ((cy - ay) / (by - ay)) * (bx - ax);
        xMin = Math.min(xMin, x);
        xMax = Math.max(xMax, x);
      }
    }
    const x0 = Math.max(0, Math.ceil(xMin - 0.5));
    const x1 = Math.min(img.width - 1, Math.floor(xMax - 0.5));
    for (let x = x0; x <= x1; x++) fn(img.data[y * img.width + x]!);
  }
}

/** Downscale by averaging (area filter), e.g. a camera frame to detection size. */
export function resizeGray(img: GrayImage, width: number, height: number): GrayImage {
  const out = createGray(width, height);
  const sx = img.width / width;
  const sy = img.height / height;
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let s = 0;
      for (let yy = y0; yy < y1; yy++)
        for (let xx = x0; xx < x1; xx++) s += img.data[yy * img.width + xx]!;
      out.data[y * width + x] = Math.round(s / ((y1 - y0) * (x1 - x0)));
    }
  }
  return out;
}
