import type { Quad } from '../geometry/homography';
import type { Detection } from './detector';

/** Main thread → worker: find the screen in a small frame. */
export interface DetectRequest {
  kind: 'detect';
  id: number;
  width: number;
  height: number;
  /** RGBA pixels (transferred, not copied). */
  rgba: ArrayBuffer;
  previous: Quad | null;
}

/** Main thread → worker: refine corners on a full-resolution frame. */
export interface RefineRequest {
  kind: 'refine';
  id: number;
  width: number;
  height: number;
  rgba: ArrayBuffer;
  /** Coarse corners, normalized. */
  quad: Quad;
}

export type WorkerRequest = DetectRequest | RefineRequest;

export interface DetectResponse extends Detection {
  kind: 'detect';
  id: number;
  /** Time spent, in milliseconds. */
  ms: number;
}

export interface RefineResponse {
  kind: 'refine';
  id: number;
  /** Refined corners (normalized), or null if refinement failed. */
  quad: Quad | null;
  /** RMS edge-fit residual in full-resolution pixels. */
  residual: number;
  ms: number;
}

export type WorkerResponse = DetectResponse | RefineResponse;
