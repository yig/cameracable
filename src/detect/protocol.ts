import type { Quad } from '../geometry/homography';
import type { Detection } from './detector';

/** Main thread → detection worker. */
export interface DetectRequest {
  id: number;
  width: number;
  height: number;
  /** RGBA pixels of the downscaled frame (transferred, not copied). */
  rgba: ArrayBuffer;
  previous: Quad | null;
}

/** Detection worker → main thread. */
export interface DetectResponse extends Detection {
  id: number;
  /** Time spent detecting, in milliseconds. */
  ms: number;
}
