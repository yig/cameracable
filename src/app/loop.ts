type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?(
    cb: (now: number, metadata: { presentedFrames?: number }) => void,
  ): number;
  cancelVideoFrameCallback?(handle: number): void;
};

/**
 * Calls `onFrame` for each new camera frame: with requestVideoFrameCallback
 * where available (no wasted renders), otherwise every animation frame.
 * `presented` is the browser's count of camera frames shown so far, where
 * it reports one; frames it skipped while we were busy show up as jumps.
 * An exception in `onFrame` does not end the loop: the next frame is tried
 * again, and `onError` is told once `ERRORS_TO_REPORT` frames in a row fail.
 * Returns a function that stops the loop.
 */
export function runFrameLoop(
  video: HTMLVideoElement,
  onFrame: (presented?: number) => void,
  onError: (err: unknown) => void = () => undefined,
): () => void {
  const v = video as VideoWithFrameCallback;
  let stopped = false;
  let handle = 0;
  let failures = 0;
  const run = (presented?: number) => {
    try {
      onFrame(presented);
      failures = 0;
    } catch (err) {
      failures++;
      if (failures === 1) console.error('Frame failed', err);
      if (failures === ERRORS_TO_REPORT) onError(err);
    }
  };

  if (typeof v.requestVideoFrameCallback === 'function') {
    const tick = (_now: number, metadata: { presentedFrames?: number }) => {
      if (stopped) return;
      handle = v.requestVideoFrameCallback!(tick);
      run(metadata.presentedFrames);
    };
    handle = v.requestVideoFrameCallback(tick);
    return () => {
      stopped = true;
      v.cancelVideoFrameCallback?.(handle);
    };
  }

  const tick = () => {
    if (stopped) return;
    handle = requestAnimationFrame(tick);
    run();
  };
  handle = requestAnimationFrame(tick);
  return () => {
    stopped = true;
    cancelAnimationFrame(handle);
  };
}

/** This many failed frames in a row are a problem worth telling the user. */
const ERRORS_TO_REPORT = 3;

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
