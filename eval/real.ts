/**
 * Real photos for evaluation: eval/real/<name>.png|jpg with a sidecar
 * eval/real/<name>.json: { "corners": [[x,y] ×4 in pixels, TL TR BR BL],
 * "aspect": 1.6 (optional, the screen's true width/height) }.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import type { Quad } from '../src/geometry/homography';
import { rgbaToGray, type GrayImage } from '../src/detect/image';

export interface RealCase {
  name: string;
  image: GrayImage;
  truth: Quad;
  aspect?: number;
}

export function realCases(dir: string): RealCase[] {
  if (!existsSync(dir)) return [];
  const out: RealCase[] = [];
  for (const file of readdirSync(dir)) {
    const m = /^(.*)\.(png|jpe?g)$/i.exec(file);
    if (!m) continue;
    const sidecar = join(dir, `${m[1]}.json`);
    if (!existsSync(sidecar)) continue;
    const meta = JSON.parse(readFileSync(sidecar, 'utf8')) as { corners: Quad; aspect?: number };
    const bytes = readFileSync(join(dir, file));
    const decoded = /png/i.test(m[2]!)
      ? PNG.sync.read(bytes)
      : jpeg.decode(bytes, { useTArray: true });
    out.push({
      name: m[1]!,
      image: rgbaToGray(decoded.data, decoded.width, decoded.height),
      truth: meta.corners,
      aspect: meta.aspect,
    });
  }
  return out;
}
