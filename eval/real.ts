/**
 * Real photos for evaluation: eval/real/<screen>/<view>.png|jpg with a sidecar
 * <view>.json: { "corners": [[x,y] ×4 in pixels, TL TR BR BL],
 * "aspect": 1.6 (optional, the screen's true width/height) }. Photos directly
 * in eval/real/ are read too. See eval/real/README.md.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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

export function realCases(dir: string, prefix = ''): RealCase[] {
  if (!existsSync(dir)) return [];
  const out: RealCase[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!prefix && statSync(join(dir, file)).isDirectory()) {
      out.push(...realCases(join(dir, file), `${file}/`));
      continue;
    }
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
      name: prefix + m[1]!,
      image: rgbaToGray(decoded.data, decoded.width, decoded.height),
      truth: meta.corners,
      aspect: meta.aspect,
    });
  }
  return out;
}
