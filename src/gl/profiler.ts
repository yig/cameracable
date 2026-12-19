import { setPassHooks } from './pass';

interface TimerExt {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

/**
 * Per-pass GPU time, for finding what limits the frame rate (open the app
 * with `?profile`). With EXT_disjoint_timer_query_webgl2 each pass's draw is
 * timed on the GPU without stalling. Without it the profiler calls
 * waits for the GPU around each pass (a one-pixel read) and measures wall-clock time: that stalls
 * every pass, so the frame rate drops, but the shares between passes still
 * show where the time goes. Passes with the same name are added up per frame
 * (the super-resolution layers, the two moiré passes). Some software GPUs
 * report timer queries that are all near zero: use `?profile=finish` there.
 */
export class Profiler {
  private readonly ext: TimerExt | null;
  private readonly pending: { name: string; query: WebGLQuery }[] = [];
  private wallStart = 0;
  private readonly totals = new Map<string, number>();
  private frames = 0;
  private readStallMs = 0;

  /** `wallClock` forces the wall-clock method (`?profile=finish`). */
  constructor(
    private readonly gl: WebGL2RenderingContext,
    wallClock = false,
  ) {
    this.ext = wallClock
      ? null
      : (gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null);
    setPassHooks({ before: (n) => this.before(n), after: (n) => this.after(n) });
  }

  get method(): string {
    return this.ext ? 'GPU timer queries' : 'wall clock, waiting for the GPU (slows rendering)';
  }

  private before(name: string): void {
    const gl = this.gl;
    if (this.ext) {
      const query = gl.createQuery();
      gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query);
      this.pending.push({ name, query });
    } else {
      this.sync();
      this.wallStart = performance.now();
    }
  }

  private after(name: string): void {
    const gl = this.gl;
    if (this.ext) {
      gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    } else {
      this.sync();
      this.add(name, performance.now() - this.wallStart);
    }
  }

  /**
   * Wait for the GPU. Chrome's gl.finish() does not, but reading a pixel of
   * the bound framebuffer does.
   */
  private sync(): void {
    const gl = this.gl;
    // Half-float targets cannot be read as bytes; ask which format works.
    const format = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT) as number;
    const type = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) as number;
    const buffer =
      type === gl.FLOAT
        ? new Float32Array(4)
        : type === gl.HALF_FLOAT
          ? new Uint16Array(4)
          : new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, format, type, buffer);
  }

  /** Time a synchronous readback (or other CPU-side stall). */
  stall<T>(fn: () => T): T {
    const t = performance.now();
    const out = fn();
    this.readStallMs += performance.now() - t;
    return out;
  }

  /** Call once per rendered frame: collects finished queries. */
  endFrame(): void {
    this.frames++;
    if (!this.ext) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT) as boolean;
    while (this.pending.length > 0) {
      const { name, query } = this.pending[0]!;
      if (!(gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE) as boolean)) break;
      if (!disjoint) this.add(name, (gl.getQueryParameter(query, gl.QUERY_RESULT) as number) / 1e6);
      gl.deleteQuery(query);
      this.pending.shift();
    }
  }

  private add(name: string, ms: number): void {
    this.totals.set(name, (this.totals.get(name) ?? 0) + ms);
  }

  /** Average ms per frame for each pass since the last call, slowest first. */
  report(): string {
    const n = Math.max(1, this.frames);
    const parts = [...this.totals]
      .sort((a, b) => b[1] - a[1])
      .map(([name, ms]) => `${name} ${(ms / n).toFixed(2)}`);
    const total = [...this.totals.values()].reduce((a, b) => a + b, 0) / n;
    const stall = this.readStallMs / n;
    this.totals.clear();
    this.frames = 0;
    this.readStallMs = 0;
    return `GPU ms/frame ${total.toFixed(2)}: ${parts.join(', ')}${stall > 0.01 ? `; readback stall ${stall.toFixed(2)}` : ''}`;
  }

  dispose(): void {
    setPassHooks(null);
    for (const { query } of this.pending) this.gl.deleteQuery(query);
  }
}
