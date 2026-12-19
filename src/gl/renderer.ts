import { squareToQuad, type Quad } from '../geometry/homography';
import { fitRect, outputSize } from '../geometry/layout';
import { averageSides, roughAspect, toPixels } from '../geometry/quad';
import { NO_CORRECTION, type ColorCorrection } from '../quality/color';
import { FLAT_FIELD, type FieldCoeffs } from '../quality/flatfield';
import { Pass } from './pass';
import chromaSource from './shaders/chroma.frag.glsl?raw';
import sharpenSource from './shaders/sharpen.frag.glsl?raw';
import colorSource from './shaders/color.frag.glsl?raw';
import copySource from './shaders/copy.frag.glsl?raw';
import presentSource from './shaders/present.frag.glsl?raw';
import temporalSource from './shaders/temporal.frag.glsl?raw';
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

/** Longest temporal average, in frames. */
const MAX_FRAMES = 8;

export interface Enhancement {
  enabled: boolean;
  /** Average over time where the image is still (noise, flicker). */
  denoise: boolean;
  /** Colour-moiré suppression, 0 (off) to 1. */
  descreen: number;
  /** Contrast-adaptive sharpening, 0 (off) to 1. */
  sharpen: number;
  color: ColorCorrection;
  /** Smooth brightness falloff across the screen (divided out). */
  field: FieldCoeffs;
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
  private readonly sharpened: RenderTarget;
  private readonly sharpen: Pass;
  private readonly chromaA: RenderTarget;
  private readonly chromaB: RenderTarget;
  private readonly chroma: Pass;
  private readonly temporal: Pass;
  private history: [RenderTarget, RenderTarget];
  private historyValid = false;
  private lastHomography = '';
  private readonly stats: RenderTarget;
  private readonly warp: Pass;
  private readonly color: Pass;
  private readonly copy: Pass;
  private readonly present: Pass;
  private readonly maxOutput: number;
  /** Aspect ratio of the last rendered output. */
  aspect = 16 / 9;
  /**
   * Render the canvas at this size (device pixels) instead of its displayed
   * size, e.g. for a projector window showing it through captureStream.
   */
  canvasSize: { width: number; height: number } | null = null;
  enhancement: Enhancement = {
    enabled: true,
    denoise: true,
    descreen: 1,
    sharpen: 0.5,
    color: NO_CORRECTION,
    field: FLAT_FIELD,
  };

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
    this.corrected = new RenderTarget(gl);
    // Last enhancement pass (sharpening, or a plain copy): mipmapped for the
    // downscaling present pass.
    this.sharpened = new RenderTarget(gl, true);
    this.sharpen = new Pass(gl, sharpenSource, 'sharpen');
    this.chromaA = new RenderTarget(gl);
    this.chromaB = new RenderTarget(gl);
    this.chroma = new Pass(gl, chromaSource, 'chroma');
    this.temporal = new Pass(gl, temporalSource, 'temporal');
    // Half floats keep the running average from banding in 8 bits.
    const float = gl.getExtension('EXT_color_buffer_float') !== null;
    this.history = [new RenderTarget(gl, false, float), new RenderTarget(gl, false, float)];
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
      let colorInput = this.warped;
      if (e.denoise) {
        colorInput = this.denoise(homography.join(','), size.width, size.height);
      } else {
        this.historyValid = false;
      }
      if (e.descreen > 0) {
        // Tap spacing grows with the output so the filter spans a similar
        // fraction of the screen at any resolution.
        const tap = Math.max(1, size.width / 640);
        this.chromaA.resize(size.width, size.height);
        this.chromaB.resize(size.width, size.height);
        const chromaInput = colorInput;
        this.chroma.run(this.chromaA, (p) => {
          p.texture('uImage', chromaInput.texture);
          p.vec2('uStep', tap / size.width, 0);
          p.float('uStrength', e.descreen);
          p.float('uLuma', e.descreen);
        });
        this.chroma.run(this.chromaB, (p) => {
          p.texture('uImage', this.chromaA.texture);
          p.vec2('uStep', 0, tap / size.height);
          p.float('uStrength', e.descreen);
          p.float('uLuma', e.descreen);
        });
        colorInput = this.chromaB;
      }
      this.corrected.resize(size.width, size.height);
      this.color.run(this.corrected, (p) => {
        p.texture('uImage', colorInput.texture);
        p.vec3('uGains', ...e.color.gains);
        p.float('uBlack', e.color.black);
        p.float('uWhite', e.color.white);
        p.floats('uField', e.field);
      });
      this.sharpened.resize(size.width, size.height);
      this.sharpen.run(this.sharpened, (p) => {
        p.texture('uImage', this.corrected.texture);
        p.vec2('uTexel', 1 / size.width, 1 / size.height);
        p.float('uAmount', e.sharpen);
      });
      this.sharpened.updateMipmaps();
      output = this.sharpened;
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

  /** Blend the warped frame into the running average; returns the result. */
  private denoise(homographyKey: string, width: number, height: number): RenderTarget {
    const [prev, next] = this.history;
    next.resize(width, height);
    const reset =
      !this.historyValid ||
      homographyKey !== this.lastHomography ||
      prev.width !== width ||
      prev.height !== height;
    this.temporal.run(next, (p) => {
      p.texture('uCurrent', this.warped.texture);
      p.texture('uHistory', prev.texture);
      p.vec2('uTexel', 1 / width, 1 / height);
      p.float('uMaxFrames', MAX_FRAMES);
      p.float('uReset', reset ? 1 : 0);
    });
    this.history = [next, prev];
    this.historyValid = true;
    this.lastHomography = homographyKey;
    return next;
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

  /**
   * The straightened (and, if enabled, enhanced) image at full output
   * resolution, as RGBA bytes with row 0 at the top. Call after `render`;
   * this stalls the GPU, so use it only on demand (text recognition).
   */
  readOutput(): { width: number; height: number; rgba: Uint8Array } | null {
    const target = this.enhancement.enabled ? this.sharpened : this.warped;
    if (target.width === 0) return null;
    return { width: target.width, height: target.height, rgba: target.read() };
  }

  /** Match the canvas's backing store to its displayed size. */
  private resizeCanvas(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvasSize?.width ?? Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = this.canvasSize?.height ?? Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  dispose(): void {
    for (const p of [
      this.warp,
      this.temporal,
      this.chroma,
      this.color,
      this.sharpen,
      this.copy,
      this.present,
    ]) {
      p.dispose();
    }
    for (const t of [
      this.warped,
      ...this.history,
      this.chromaA,
      this.chromaB,
      this.corrected,
      this.sharpened,
      this.stats,
    ]) {
      t.dispose();
    }
    this.video.dispose();
  }
}
