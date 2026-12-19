import type { Quad } from '../geometry/homography';
import { toPixels } from '../geometry/quad';
import { DETECT_WIDTH_PX } from './constants';
import { detectScreen } from './detector';
import { resizeGray, type GrayImage } from './image';
import { refineQuad } from './refine';

export interface Located {
  /** Corners in full-resolution pixels, TL TR BR BL. */
  quad: Quad;
  confidence: number;
  refined: boolean;
}

/**
 * The whole detection pipeline on one full-resolution frame, as the app runs
 * it across its worker messages: detect on a downscaled copy, then refine at
 * full resolution. Used by the evaluation harness.
 */
export function locateScreen(full: GrayImage): Located | null {
  const w = Math.min(DETECT_WIDTH_PX, full.width);
  const h = Math.round((w * full.height) / full.width);
  const small = w === full.width ? full : resizeGray(full, w, h);
  const d = detectScreen(small);
  if (!d.quad) return null;
  const coarse = toPixels(d.quad, full.width, full.height);
  const r = refineQuad(full, coarse);
  return { quad: r ? r.quad : coarse, confidence: d.confidence, refined: r !== null };
}
