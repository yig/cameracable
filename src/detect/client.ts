import type { Quad } from '../geometry/homography';
import type { DetectRequest, DetectResponse } from './protocol';

/** Width of the frame sent to the detector, in pixels. */
export const DETECT_WIDTH = 480;

/**
 * Runs detection in a worker without ever blocking rendering: a frame is
 * sent only when the worker is idle and the minimum interval has passed.
 */
export class DetectorClient {
  private readonly worker: Worker;
  private readonly canvas = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private busy = false;
  private lastSent = 0;
  private nextId = 1;

  constructor(
    private readonly onResult: (r: DetectResponse) => void,
    /** Minimum time between detections. */
    public intervalMs = 200,
  ) {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<DetectResponse>) => {
      this.busy = false;
      this.onResult(e.data);
    };
    this.worker.onerror = (e) => {
      this.busy = false;
      console.error('Detection worker error', e.message);
    };
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2D canvas is not available.');
    this.ctx = ctx;
  }

  /** Send the current frame if the worker is free and enough time has passed. */
  maybeDetect(video: HTMLVideoElement, previous: Quad | null, now = performance.now()): void {
    if (this.busy || now - this.lastSent < this.intervalMs) return;
    if (video.videoWidth === 0) return;
    const width = Math.min(DETECT_WIDTH, video.videoWidth);
    const height = Math.round((width * video.videoHeight) / video.videoWidth);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.ctx.drawImage(video, 0, 0, width, height);
    const { data } = this.ctx.getImageData(0, 0, width, height);
    const request: DetectRequest = {
      id: this.nextId++,
      width,
      height,
      rgba: data.buffer,
      previous,
    };
    this.busy = true;
    this.lastSent = now;
    this.worker.postMessage(request, [data.buffer]);
  }

  dispose(): void {
    this.worker.terminate();
  }
}
