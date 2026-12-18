import { squareToQuad, type Quad } from '../geometry/homography';
import { fitRect, outputSize } from '../geometry/layout';
import { averageSides, roughAspect, toPixels } from '../geometry/quad';
import { NO_CORRECTION, type ColorCorrection } from '../quality/color';
import { Pass } from './pass';
import colorSource from './shaders/color.frag.glsl?raw';
import copySource from './shaders/copy.frag.glsl?raw';
import presentSource from './shaders/present.frag.glsl?raw';
import warpSource from './shaders/warp.frag.glsl?raw';
import { RenderTarget, VideoTexture } from './target';

const MAX_OUTPUT = 3840;
/** Width of the downsampled copy read back for image statistics. */
export const STATS_WIDTH = 128;

export interface Frame {
  video: HTMLVideoElement;
  /** Screen corners, normalized video coordinates, TL TR BR BL. */
  quad: Quad;
  /** Output width / height; defaults to a rough estimate from the quad. */
  aspect?: number;
}

/** Smooth brightness falloff across the screen: 6 polynomial coefficients. */
export type FlatField = readonly [number, number, number, number, number, number];
export const FLAT: FlatField = [1, 0, 0, 0, 0, 0];

export interface Enhancement {
  enabled: boolean;
  color: ColorCorrection;
  field: FlatField;
}

/**
 * The per-frame GPU pipeline:
 *   camera texture → warp → color (flat field, white balance, levels) → canvas.
 * A small downsampled copy of the warped image can be read back for the
 * statistics that drive the color pass. See docs/ARCHITECTURE.md.
 */
export class Renderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly video: VideoTexture;
  private readonly warped: RenderTarget;
  private readonly corrected: RenderTarget;
  private readonly stats: RenderTarget;
  private readonly warp: Pass;
  private readonly color: Pass;
  private readonly copy: Pass;
  private readonly present: Pass;
  private readonly maxOutput: number;
  /** Aspect ratio of the last rendered output. */
  aspect = 16 / 9;
  enhancement: Enhancement = { enabled: true, color: NO_CORRECTION, field: FLAT };

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('WebGL2 is not available.');
    this.gl = gl;
    this.video = new VideoTexture(gl);
    this.warped = new RenderTarget(gl, true);
    this.corrected = new RenderTarget(gl, true);
    this.stats = new RenderTarget(gl);
    this.warp = new Pass(gl, warpSource, 'warp');
    this.color = new Pass(gl, colorSource, 'color');
    this.copy = new Pass(gl, copySource, 'copy');
    this.present = new Pass(gl, presentSource, 'present');
    this.maxOutput = Math.min(MAX_OUTPUT, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
  }

  get isContextLost(): boolean {
    return this.gl.isContextLost();
  }

  /** Render one frame. Returns false if the video has no frame yet. */
  render(frame: Frame): boolean {
    const { video, quad } = frame;
    if (!this.video.update(video)) return false;
    const homography = squareToQuad(quad);
    if (!homography) return false;

    const quadPx = toPixels(quad, this.video.width, this.video.height);
    this.aspect = frame.aspect ?? roughAspect(quadPx);
    const size = outputSize(averageSides(quadPx).height, this.aspect, this.maxOutput);
    this.warped.resize(size.width, size.height);

    this.warp.run(this.warped, (p) => {
      p.texture('uSource', this.video.texture);
      p.vec2('uSourceSize', this.video.width, this.video.height);
      p.mat3('uHomography', homography);
    });
    this.warped.updateMipmaps();

    let output = this.warped;
    const e = this.enhancement;
    if (e.enabled) {
      this.corrected.resize(size.width, size.height);
      this.color.run(this.corrected, (p) => {
        p.texture('uImage', this.warped.texture);
        p.vec3('uGains', ...e.color.gains);
        p.float('uBlack', e.color.black);
        p.float('uWhite', e.color.white);
        p.floats('uField', e.field);
      });
      this.corrected.updateMipmaps();
      output = this.corrected;
    }

    this.resizeCanvas();
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const rect = fitRect(gl.drawingBufferWidth, gl.drawingBufferHeight, this.aspect);
    this.present.run(null, (p) => p.texture('uImage', output.texture), rect);
    return true;
  }

  /**
   * A small (STATS_WIDTH wide) average-downsampled copy of the uncorrected
   * straightened image, as RGBA bytes with row 0 at the top. Call after
   * `render`; this stalls the GPU briefly, so use it at most a few times a
   * second.
   */
  readStats(): { width: number; height: number; rgba: Uint8Array } | null {
    if (this.warped.width === 0) return null;
    const width = Math.min(STATS_WIDTH, this.warped.width);
    const height = Math.max(1, Math.round((width * this.warped.height) / this.warped.width));
    this.stats.resize(width, height);
    this.copy.run(this.stats, (p) => p.texture('uImage', this.warped.texture));
    return { width, height, rgba: this.stats.read() };
  }

  /** Match the canvas's backing store to its displayed size. */
  private resizeCanvas(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  dispose(): void {
    for (const p of [this.warp, this.color, this.copy, this.present]) p.dispose();
    for (const t of [this.warped, this.corrected, this.stats]) t.dispose();
    this.video.dispose();
  }
}
