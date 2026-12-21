import type { Quad } from '../geometry/homography';
import type { DetectResponse, RefineResponse, WorkerRequest, WorkerResponse } from './protocol';

import { DETECT_WIDTH_PX } from './constants';

/** A refinement not answered by then is given up (worker stuck or failed). */
const REFINE_TIMEOUT_MS = 8000;
/** Largest frame width used for sub-pixel refinement. */
export const REFINE_MAX_WIDTH = 2048;

/**
 * Talks to the detection worker without ever blocking rendering: a detection
 * frame is sent only when no detection is in flight and the minimum interval
 * has passed. Refinement requests are occasional and return a promise.
 */
export class DetectorClient {
  private readonly worker: Worker;
  private readonly small = document.createElement('canvas');
  private readonly large = document.createElement('canvas');
  private busy = false;
  private lastSent = 0;
  private nextId = 1;
  private readonly pendingRefines = new Map<number, (r: RefineResponse | null) => void>();

  constructor(
    private readonly onResult: (r: DetectResponse) => void,
    /** Minimum time between detections. */
    public intervalMs = 200,
  ) {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const r = e.data;
      if (r.kind === 'detect') {
        this.busy = false;
        this.onResult(r);
      } else {
        this.pendingRefines.get(r.id)?.(r);
        this.pendingRefines.delete(r.id);
      }
    };
    this.worker.onerror = (e) => {
      this.busy = false;
      console.error('Detection worker error', e.message);
      // Whatever was asked will not be answered.
      for (const resolve of this.pendingRefines.values()) resolve(null);
      this.pendingRefines.clear();
    };
  }

  /** Send the current frame if no detection is running and enough time has passed. */
  maybeDetect(video: HTMLVideoElement, previous: Quad | null, now = performance.now()): void {
    if (this.busy || now - this.lastSent < this.intervalMs) return;
    const frame = grabFrame(this.small, video, DETECT_WIDTH_PX);
    if (!frame) return;
    this.busy = true;
    this.lastSent = now;
    this.post({ kind: 'detect', id: this.nextId++, ...frame, previous }, frame.rgba);
  }

  /** Refine corners on a full-resolution frame (up to REFINE_MAX_WIDTH wide). */
  refine(video: HTMLVideoElement, quad: Quad): Promise<RefineResponse | null> {
    const frame = grabFrame(this.large, video, REFINE_MAX_WIDTH);
    if (!frame) return Promise.resolve(null);
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pendingRefines.set(id, resolve);
      this.post({ kind: 'refine', id, ...frame, quad }, frame.rgba);
      // Never leave a caller waiting: give up after a while.
      setTimeout(() => {
        if (this.pendingRefines.delete(id)) resolve(null);
      }, REFINE_TIMEOUT_MS);
    });
  }

  dispose(): void {
    this.worker.terminate();
  }

  private post(req: WorkerRequest, transfer: ArrayBuffer): void {
    this.worker.postMessage(req, [transfer]);
  }
}

/** Draw the video into `canvas` at most `maxWidth` wide and read its RGBA pixels. */
export function grabFrame(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  maxWidth: number,
): { width: number; height: number; rgba: ArrayBuffer } | null {
  if (video.videoWidth === 0) return null;
  const width = Math.min(maxWidth, video.videoWidth);
  const height = Math.round((width * video.videoHeight) / video.videoWidth);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, width, height);
  return { width, height, rgba: ctx.getImageData(0, 0, width, height).data.buffer };
}
