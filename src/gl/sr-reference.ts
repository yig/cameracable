/**
 * Weights of the ×2 super-resolution network (tools/sr/model.py) in the
 * layout the shaders read, and a CPU reference of what the shaders compute,
 * so the layout is unit-tested against PyTorch's own output.
 */
export interface SrLayer {
  /** First layer: 9 taps × 4 outputs. Later layers: 9 taps × [positive, negative] column-major mat4s. */
  w: number[];
  b: number[];
}

export interface SrWeights {
  first: SrLayer;
  /** Hidden layers, then the output layer (4 sub-pixel residuals). */
  layers: SrLayer[];
}

/** Upscale a brightness image (row-major, values 0..1) to twice the size. */
export function referenceUpscale(
  luma: ArrayLike<number>,
  width: number,
  height: number,
  weights: SrWeights,
): Float32Array {
  const n = width * height;
  let feat = new Float32Array(n * 4);
  const lum = Float32Array.from(luma);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let o = 0; o < 4; o++) {
        let acc = weights.first.b[o]!;
        for (let t = 0; t < 9; t++) {
          const v =
            lum[
              Math.min(height - 1, Math.max(0, y + Math.floor(t / 3) - 1)) * width +
                Math.min(width - 1, Math.max(0, x + (t % 3) - 1))
            ]!;
          acc += weights.first.w[t * 4 + o]! * v;
        }
        feat[(y * width + x) * 4 + o] = acc;
      }
    }
  }
  for (const layer of weights.layers) {
    const next = new Float32Array(n * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const acc = layer.b.slice(0, 4);
        for (let t = 0; t < 9; t++) {
          const qx = Math.min(width - 1, Math.max(0, x + (t % 3) - 1));
          const qy = Math.min(height - 1, Math.max(0, y + Math.floor(t / 3) - 1));
          for (let part = 0; part < 2; part++) {
            const base = (2 * t + part) * 16;
            for (let i = 0; i < 4; i++) {
              const v = feat[(qy * width + qx) * 4 + i]!;
              const a = part === 0 ? Math.max(v, 0) : Math.max(-v, 0);
              if (a === 0) continue;
              for (let o = 0; o < 4; o++) acc[o]! += layer.w[base + i * 4 + o]! * a;
            }
          }
        }
        next.set(acc, (y * width + x) * 4);
      }
    }
    feat = next;
  }
  // Compose: bilinear upsampling (texel centres, edges clamped) + residual.
  const W = width * 2;
  const H = height * 2;
  const out = new Float32Array(W * H);
  const sample = (x: number, y: number) =>
    lum[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))]!;
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const sx = (px + 0.5) / 2 - 0.5;
      const sy = (py + 0.5) / 2 - 0.5;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const base =
        (1 - fy) * ((1 - fx) * sample(x0, y0) + fx * sample(x0 + 1, y0)) +
        fy * ((1 - fx) * sample(x0, y0 + 1) + fx * sample(x0 + 1, y0 + 1));
      const c = (py % 2) * 2 + (px % 2);
      const r = feat[((py >> 1) * width + (px >> 1)) * 4 + c]!;
      out[py * W + px] = base + r;
    }
  }
  return out;
}
