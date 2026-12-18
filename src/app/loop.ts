type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?(cb: () => void): number;
  cancelVideoFrameCallback?(handle: number): void;
};

/**
 * Calls `onFrame` for each new camera frame: with requestVideoFrameCallback
 * where available (no wasted renders), otherwise every animation frame.
 * Returns a function that stops the loop.
 */
export function runFrameLoop(video: HTMLVideoElement, onFrame: () => void): () => void {
  const v = video as VideoWithFrameCallback;
  let stopped = false;
  let handle = 0;

  if (typeof v.requestVideoFrameCallback === 'function') {
    const tick = () => {
      if (stopped) return;
      onFrame();
      handle = v.requestVideoFrameCallback!(tick);
    };
    handle = v.requestVideoFrameCallback(tick);
    return () => {
      stopped = true;
      v.cancelVideoFrameCallback?.(handle);
    };
  }

  const tick = () => {
    if (stopped) return;
    onFrame();
    handle = requestAnimationFrame(tick);
  };
  handle = requestAnimationFrame(tick);
  return () => {
    stopped = true;
    cancelAnimationFrame(handle);
  };
}

/** Frames per second over a sliding window of recent frame times. */
export class RateMeter {
  private times: number[] = [];

  tick(now: number): void {
    this.times.push(now);
    while (this.times.length > 0 && now - this.times[0]! > 1000) this.times.shift();
  }

  get rate(): number {
    if (this.times.length < 2) return 0;
    const span = this.times[this.times.length - 1]! - this.times[0]!;
    return span > 0 ? ((this.times.length - 1) * 1000) / span : 0;
  }
}
