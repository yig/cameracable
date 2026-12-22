/**
 * Decides when the enhancement steps should be shed to keep up with the
 * camera. It compares the frames we rendered with the frames the camera
 * presented (requestVideoFrameCallback's `presentedFrames`): while we keep
 * up they are equal, and when rendering is too slow the browser skips camera
 * frames. Over a window of a few seconds, rendering fewer than `KEEP_UP` of
 * them, or of `ENOUGH_FPS` if the camera is faster than that, asks for the next step to be shed; then a fresh window starts, so
 * the effect of each step is seen before the next one goes.
 */
export class SpeedGovernor {
  private start: { time: number; rendered: number; presented: number } | null = null;
  private rendered = 0;

  constructor(
    /** Window length, ms. */
    private readonly windowMs = 3000,
  ) {}

  /**
   * Record a rendered frame. Returns true when a step should be shed now.
   * Without a presented-frame count (older browsers) it never sheds.
   */
  frame(now: number, presented: number | undefined): boolean {
    this.rendered++;
    if (presented === undefined) return false;
    if (!this.start || presented < this.start.presented) {
      this.start = { time: now, rendered: this.rendered, presented };
      return false;
    }
    if (now - this.start.time < this.windowMs) return false;
    const shown = presented - this.start.presented;
    const drawn = this.rendered - this.start.rendered;
    const seconds = (now - this.start.time) / 1000;
    const camera = shown / seconds;
    this.start = { time: now, rendered: this.rendered, presented };
    // A camera this slow is not something enhancement steps are blocking.
    return camera >= MIN_CAMERA_FPS && drawn < KEEP_UP * Math.min(shown, ENOUGH_FPS * seconds);
  }

  /** Start over, e.g. after the camera or the settings changed. */
  reset(): void {
    this.start = null;
  }
}

const KEEP_UP = 0.85;
const MIN_CAMERA_FPS = 5;
/** Smooth enough not to give up quality for more. */
const ENOUGH_FPS = 30;
