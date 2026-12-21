import { describe, expect, it } from 'vitest';
import type { Quad } from '../geometry/homography';
import type { RgbImage } from '../quality/color';
import { buildReference, exposureFrom } from './reference';

const W = 64;
const H = 36;
const quad: Quad = [
  [0.3, 0.3],
  [0.7, 0.3],
  [0.7, 0.7],
  [0.3, 0.7],
];

/** The camera's view: a desk with a texture, a lamp-lit half that the screen lights up, the screen. */
function view(screen: number, exposure: number[], glow = 0): RgbImage {
  const data = new Float32Array(W * H * 3);
  for (let p = 0; p < W * H; p++) {
    const u = ((p % W) + 0.5) / W;
    const v = (Math.floor(p / W) + 0.5) / H;
    const on = u > 0.3 && u < 0.7 && v > 0.3 && v < 0.7;
    const desk = 0.05 + 0.1 * ((p * 7) % 10) * 0.1 + (u > 0.5 ? glow * screen : 0);
    for (let c = 0; c < 3; c++) data[3 * p + c] = Math.min(1, exposure[c]! * (on ? screen : desk));
  }
  return { width: W, height: H, data };
}

describe('exposure reference', () => {
  const exposures = [0.7, 0.9, 1.1, 1.2];
  const screens = [0.9, 0.5, 0.2, 0.05];
  const views = screens.map((s, k) => [
    view(
      s,
      [1, 1, 1].map((x) => x * exposures[k]!),
      0.2,
    ),
  ]);
  const ref = buildReference(views, exposures, quad)!;

  it('uses only steady spots away from the screen', () => {
    expect(ref.pixels.length).toBeGreaterThan(200);
    for (const p of ref.pixels) expect((p % W) / W).toBeLessThan(0.5);
  });

  it('reads exposure and white balance, whatever is on the screen', () => {
    for (const s of [0, 0.3, 1]) {
      const e = exposureFrom(ref, view(s, [1.5, 1.2, 0.8], 0.2))!;
      [1.5, 1.2, 0.8].forEach((x, c) => expect(e[c]).toBeCloseTo(x, 2));
    }
  });

  it('gives up when the view changed or is another size', () => {
    const moved = view(0.5, [1, 1, 1]);
    for (let i = 0; i < moved.data.length; i++) moved.data[i] = 0.02 + (0.4 * ((i * 13) % 17)) / 17;
    expect(exposureFrom(ref, moved)).toBeNull();
    expect(exposureFrom(ref, { width: 1, height: 1, data: new Float32Array(3) })).toBeNull();
  });

  it('needs enough of the surroundings', () => {
    const all: Quad = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    expect(buildReference(views, exposures, all)).toBeNull();
  });
});
