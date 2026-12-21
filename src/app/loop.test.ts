import { describe, expect, it, vi } from 'vitest';
import { RateMeter, runFrameLoop } from './loop';

describe('runFrameLoop', () => {
  /** A video whose frames arrive when the test says so. */
  function fakeVideo() {
    let next: ((now: number, m: { presentedFrames?: number }) => void) | null = null;
    return {
      requestVideoFrameCallback(cb: typeof next) {
        next = cb;
        return 1;
      },
      cancelVideoFrameCallback() {
        next = null;
      },
      frame() {
        const cb = next;
        next = null;
        cb?.(0, {});
      },
    };
  }

  it('keeps going after an exception and reports repeated ones once', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const v = fakeVideo();
    let calls = 0;
    const onError = vi.fn();
    const stop = runFrameLoop(
      v as unknown as HTMLVideoElement,
      () => {
        calls++;
        if (calls <= 5) throw new Error('boom');
      },
      onError,
    );
    for (let i = 0; i < 8; i++) v.frame();
    expect(calls).toBe(8);
    expect(onError).toHaveBeenCalledTimes(1);
    stop();
    v.frame();
    expect(calls).toBe(8);
    log.mockRestore();
  });
});

describe('RateMeter', () => {
  it('measures a steady 30 fps', () => {
    const m = new RateMeter();
    for (let i = 0; i <= 60; i++) m.tick(i * (1000 / 30));
    expect(m.rate).toBeCloseTo(30, 6);
  });

  it('reports 0 before two frames', () => {
    const m = new RateMeter();
    m.tick(0);
    expect(m.rate).toBe(0);
  });
});
