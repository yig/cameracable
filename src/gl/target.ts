/** Create a 2D texture with linear filtering and clamped edges. */
export function createTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

/** An offscreen texture that passes can render into and sample from. */
export class RenderTarget {
  readonly texture: WebGLTexture;
  readonly framebuffer: WebGLFramebuffer;
  width = 0;
  height = 0;

  /** Whether the mipmaps match the image (they cost time, so only on request). */
  private mipmapped = false;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    /** RGBA16F where rendering to half floats is supported, else RGBA8. */
    readonly highPrecision = false,
  ) {
    this.texture = createTexture(gl);
    this.framebuffer = gl.createFramebuffer();
  }

  /** The image was drawn over: mipmaps are out of date (called by `Pass.run`). */
  changed(): void {
    if (this.mipmapped) this.useMipmaps(false);
  }

  /**
   * Sample with mipmaps or without. With them, drawing the image at a
   * smaller size averages pixels (anti-aliasing, cheap statistics) instead
   * of skipping them.
   */
  useMipmaps(on: boolean): void {
    if (on === this.mipmapped) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    if (on) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      on ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
    );
    this.mipmapped = on;
  }

  /** Replace the image with these RGBA bytes (row 0 = top). */
  write(width: number, height: number, rgba: Uint8Array): void {
    const gl = this.gl;
    this.resize(width, height);
    this.changed();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  }

  /** Read the pixels back (RGBA bytes, row 0 = top of the image). */
  read(): Uint8Array {
    const gl = this.gl;
    const out = new Uint8Array(this.width * this.height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }

  /** (Re)allocate storage if the size changed. */
  resize(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    const gl = this.gl;
    this.changed();
    this.width = width;
    this.height = height;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    if (this.highPrecision) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Free the storage while the target is not in use; `resize` brings it back. */
  release(): void {
    if (this.width > 1 || this.height > 1) this.resize(1, 1);
  }

  dispose(): void {
    this.gl.deleteTexture(this.texture);
    this.gl.deleteFramebuffer(this.framebuffer);
  }
}

/** Camera frames uploaded into a texture (row 0 = top of the image). */
export class VideoTexture {
  readonly texture: WebGLTexture;
  width = 0;
  height = 0;
  /** How long handing over a frame keeps the page busy, ms (running average). */
  copyMs = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.texture = createTexture(gl);
  }

  /** Copy the video's current frame. Returns false if no frame is ready. */
  update(video: HTMLVideoElement): boolean {
    if (video.readyState < video.HAVE_CURRENT_DATA || video.videoWidth === 0) return false;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    this.width = video.videoWidth;
    this.height = video.videoHeight;
    // Not texSubImage2D, even at the same size: Safari copies video on the GPU
    // only for this exact call, and otherwise converts each frame on the CPU.
    const start = performance.now();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    this.copyMs += 0.1 * (performance.now() - start - this.copyMs);
    return true;
  }

  dispose(): void {
    this.gl.deleteTexture(this.texture);
  }
}

/**
 * Reads a render target back without stalling: `start` queues the copy into
 * a pixel buffer behind a fence, and `poll` returns the bytes once the GPU
 * has finished (usually a frame or two later). One read at a time.
 */
export class AsyncReader {
  private readonly buffer: WebGLBuffer;
  private fence: WebGLSync | null = null;
  private size = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.buffer = gl.createBuffer();
  }

  get pending(): boolean {
    return this.fence !== null;
  }

  /** Queue a read of the whole target (RGBA bytes, row 0 = top of the image). */
  start(target: RenderTarget): void {
    const gl = this.gl;
    this.size = target.width * target.height * 4;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, this.size, gl.STREAM_READ);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.readPixels(0, 0, target.width, target.height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    if (this.fence) gl.deleteSync(this.fence);
    this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  }

  /** The bytes of the last `start` if the GPU is done (or `wait`), else null. */
  poll(wait = false): Uint8Array | null {
    const gl = this.gl;
    if (!this.fence) return null;
    if (!wait) {
      const status = gl.clientWaitSync(this.fence, 0, 0);
      if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED) return null;
    }
    gl.deleteSync(this.fence);
    this.fence = null;
    const out = new Uint8Array(this.size);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    return out;
  }

  dispose(): void {
    if (this.fence) this.gl.deleteSync(this.fence);
    this.gl.deleteBuffer(this.buffer);
  }
}
