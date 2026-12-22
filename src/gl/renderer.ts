import { squareToQuad, type Quad } from '../geometry/homography';
import { fitRect, outputSize } from '../geometry/layout';
import { averageSides, roughAspect, toPixels } from '../geometry/quad';
import { NO_CORRECTION, type ColorCorrection } from '../quality/color';
import { FLAT_FIELD, type FieldCoeffs } from '../quality/flatfield';
import type { CalibrationMaps, Stats } from '../quality/enhancer';
import { Pass, type Viewport } from './pass';
import { Profiler } from './profiler';
import areaSource from './shaders/area.frag.glsl?raw';
import chromaSource from './shaders/chroma.frag.glsl?raw';
import sharpenSource from './shaders/sharpen.frag.glsl?raw';
import { SuperResolution } from './super-resolution';
import colorSource from './shaders/color.frag.glsl?raw';
import copySource from './shaders/copy.frag.glsl?raw';
import extremesSource from './shaders/extremes.frag.glsl?raw';
import overlaySource from './shaders/overlay.frag.glsl?raw';
import presentSource from './shaders/present.frag.glsl?raw';
import temporalSource from './shaders/temporal.frag.glsl?raw';
import warpSource from './shaders/warp.frag.glsl?raw';
import { AsyncReader, createTexture, RenderTarget, VideoTexture } from './target';

/** Paints an overlay on a transparent 2D canvas of the given size. */
export type OverlayDrawer = (ctx: CanvasRenderingContext2D, width: number, height: number) => void;

const MAX_OUTPUT = 3840;
/** Width of the downsampled copy read back for image statistics. */
export const STATS_WIDTH = 128;
/** Width of the small view of the whole camera frame read back with them. */
const CAMERA_VIEW_WIDTH = 64;
/** The straightened image is never made narrower than this for a small canvas. */
const MIN_OUTPUT_WIDTH = 480;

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
  /** Halo-free sharpening, 0 (off) to 1 (used when not super-resolving). */
  sharpen: number;
  /**
   * ×2 super-resolution when the output is shown larger than it was
   * captured (it replaces sharpening then: the model sharpens too).
   */
  superResolve: boolean;
  color: ColorCorrection;
  /** Smooth brightness falloff across the screen (divided out). */
  field: FieldCoeffs;
  /** Measured corrections; when set they replace `color` and `field`. */
  calibration: CalibrationMaps | null;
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
  private readonly sr: SuperResolution | null;
  /** The last enhanced image presented (for readOutput). */
  private lastOutput: RenderTarget | null = null;
  /**
   * Work at the resolution the camera captured even if the canvas is
   * smaller: for reading text and measuring blur. Otherwise the image is
   * made only as large as it is shown.
   */
  fullDetail = false;
  /** Frames in a row rendered at full detail (denoising needs a few). */
  detailFrames = 0;
  /** Whether the last frame was super-resolved. */
  superResolved = false;
  private readonly chromaA: RenderTarget;
  private readonly chromaB: RenderTarget;
  private readonly chroma: Pass;
  private readonly temporal: Pass;
  private history: [RenderTarget, RenderTarget];
  private historyValid = false;
  private lastHomography = '';
  /** Average, min and max statistics images stacked, read back in one go. */
  private readonly stats: RenderTarget;
  private readonly statsReader: AsyncReader;
  private statsSize = { width: 0, height: 0, cameraWidth: 0, cameraHeight: 0 };
  private readonly area: Pass;
  /** The straightened image the statistics were last requested for (`readKept`). */
  private readonly kept: RenderTarget;
  /** Colour-corrected copy for `readPlain`. */
  private readonly plain: RenderTarget;
  private readonly extremes: Pass;
  private readonly warp: Pass;
  private readonly color: Pass;
  private readonly copy: Pass;
  private readonly present: Pass;
  private readonly overlayPass: Pass;
  private readonly overlayTexture: WebGLTexture;
  private overlay: OverlayDrawer | null = null;
  /** Size the overlay texture was last drawn at ('' = needs drawing). */
  private overlaySize = '';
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
    superResolve: true,
    color: NO_CORRECTION,
    field: FLAT_FIELD,
    calibration: null,
  };
  /** Textures of the calibration maps, and which maps they hold. */
  private readonly mapTextures: { white: WebGLTexture; black: WebGLTexture; curve: WebGLTexture };
  private uploadedMaps: CalibrationMaps | null = null;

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
    this.warped = new RenderTarget(gl);
    this.corrected = new RenderTarget(gl);
    this.kept = new RenderTarget(gl);
    this.plain = new RenderTarget(gl);
    this.sharpened = new RenderTarget(gl);
    this.sharpen = new Pass(gl, sharpenSource, 'sharpen');
    this.sr = SuperResolution.supported(gl) ? new SuperResolution(gl) : null;
    this.chromaA = new RenderTarget(gl);
    this.chromaB = new RenderTarget(gl);
    this.chroma = new Pass(gl, chromaSource, 'chroma');
    this.temporal = new Pass(gl, temporalSource, 'temporal');
    // Half floats keep the running average from banding in 8 bits.
    const float = gl.getExtension('EXT_color_buffer_float') !== null;
    this.history = [new RenderTarget(gl, float), new RenderTarget(gl, float)];
    this.stats = new RenderTarget(gl);
    this.statsReader = new AsyncReader(gl);
    this.mapTextures = {
      white: createTexture(gl),
      black: createTexture(gl),
      curve: createTexture(gl),
    };
    this.area = new Pass(gl, areaSource, 'area');
    this.extremes = new Pass(gl, extremesSource, 'extremes');
    this.warp = new Pass(gl, warpSource, 'warp');
    this.color = new Pass(gl, colorSource, 'color');
    this.copy = new Pass(gl, copySource, 'copy');
    this.present = new Pass(gl, presentSource, 'present');
    this.overlayPass = new Pass(gl, overlaySource, 'overlay');
    this.overlayTexture = createTexture(gl);
    this.maxOutput = Math.min(MAX_OUTPUT, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
  }

  /** Start timing every pass (see Profiler). */
  startProfiling(wallClock = false): Profiler {
    return new Profiler(this.gl, wallClock);
  }

  /** Time the page spends copying a camera frame to the GPU, ms. */
  get copyMs(): number {
    return this.video.copyMs;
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
    this.resizeCanvas();
    const shown = fitRect(this.gl.drawingBufferWidth, this.gl.drawingBufferHeight, this.aspect);
    // More pixels than are shown would only cost time and memory. (`size` is
    // what the camera captured, or what is shown if that is less.)
    const largest = this.fullDetail
      ? this.maxOutput
      : Math.min(this.maxOutput, Math.max(MIN_OUTPUT_WIDTH, shown.width, shown.height));
    const size = outputSize(averageSides(quadPx), this.aspect, largest);
    this.detailFrames = this.fullDetail ? this.detailFrames + 1 : 0;
    this.warped.resize(size.width, size.height);

    this.warp.run(this.warped, (p) => {
      p.texture('uSource', this.video.texture);
      p.vec2('uSourceSize', this.video.width, this.video.height);
      p.mat3('uHomography', homography);
    });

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
      this.correctColor(colorInput, this.corrected);
      // Shown larger than it was captured: super-resolve instead of
      // sharpening (the model sharpens too; doing both overshoots).
      const upscale = shown.width / size.width;
      this.superResolved =
        e.superResolve && this.sr !== null && upscale > 1.25 && 2 * size.width <= this.maxOutput;
      if (this.superResolved) {
        output = this.sr!.run(this.corrected);
      } else if (e.sharpen <= 0) {
        output = this.corrected;
      } else {
        this.sharpened.resize(size.width, size.height);
        this.sharpen.run(this.sharpened, (p) => {
          p.texture('uImage', this.corrected.texture);
          p.vec2('uTexel', 1 / size.width, 1 / size.height);
          p.float('uAmount', e.sharpen);
        });
        output = this.sharpened;
      }
    } else {
      this.superResolved = false;
    }
    this.lastOutput = output;
    this.releaseUnused();
    return this.presentLast();
  }

  /** Run the colour pass (estimated or calibrated correction). */
  private correctColor(input: RenderTarget, target: RenderTarget): void {
    const e = this.enhancement;
    const maps = e.calibration;
    if (maps) this.uploadMaps(maps);
    this.color.run(target, (p) => {
      p.texture('uImage', input.texture);
      p.vec3('uGains', ...e.color.gains);
      p.float('uBlack', e.color.black);
      p.float('uWhite', e.color.white);
      p.floats('uField', e.field);
      p.int('uMapped', maps ? 1 : 0);
      if (maps) {
        p.texture('uWhiteMap', this.mapTextures.white);
        p.texture('uBlackMap', this.mapTextures.black);
        p.texture('uCurve', this.mapTextures.curve);
        p.vec3('uExposure', ...maps.exposure);
        p.int('uUseCurve', maps.curve ? 1 : 0);
        p.float('uCurvePoints', maps.curve ? maps.curve.length / 3 : 2);
        p.mat3('uMatrix', maps.matrix);
      }
    });
  }

  /**
   * Free the image memory of the steps this frame did not use. At 4K they
   * hold hundreds of megabytes, and phones kill pages that use too much.
   */
  private releaseUnused(): void {
    const e = this.enhancement;
    if (!e.enabled || !e.denoise) {
      this.historyValid = false;
      for (const t of this.history) t.release();
    }
    if (!e.enabled || e.descreen <= 0) {
      this.chromaA.release();
      this.chromaB.release();
    }
    if (!e.enabled) this.corrected.release();
    if (this.lastOutput !== this.sharpened) this.sharpened.release();
    if (!this.superResolved) this.sr?.release();
  }

  /**
   * Draw the last enhanced image (and overlay) to the canvas again, without
   * a new camera frame: while paused, and after the canvas changes size.
   */
  presentLast(): boolean {
    const output = this.lastOutput;
    if (!output || output.width === 0) return false;
    this.resizeCanvas();
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const rect = fitRect(gl.drawingBufferWidth, gl.drawingBufferHeight, this.aspect);
    // Shown smaller than it is: average pixels rather than skip them.
    output.useMipmaps(output.width > 1.05 * rect.width);
    this.present.run(null, (p) => p.texture('uImage', output.texture), rect);
    if (this.overlay) this.drawOverlay(this.overlay, rect);
    return true;
  }

  /**
   * Draw something over the presented image (sharp text), at the canvas's
   * resolution: `draw` paints a transparent canvas the size of the shown
   * image, and is called again whenever that size changes. Null removes it.
   */
  setOverlay(draw: OverlayDrawer | null): void {
    this.overlay = draw;
    this.overlaySize = '';
  }

  private drawOverlay(draw: OverlayDrawer, rect: Viewport): void {
    const gl = this.gl;
    const key = `${rect.width}x${rect.height}`;
    if (key !== this.overlaySize) {
      this.overlaySize = key;
      const canvas = document.createElement('canvas');
      canvas.width = rect.width;
      canvas.height = rect.height;
      draw(canvas.getContext('2d')!, rect.width, rect.height);
      gl.bindTexture(gl.TEXTURE_2D, this.overlayTexture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.overlayPass.run(null, (p) => p.texture('uImage', this.overlayTexture), rect);
    gl.disable(gl.BLEND);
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
   * Small (STATS_WIDTH wide) copies of the uncorrected straightened image, as
   * RGBA bytes with row 0 at the top: `rgba` averages each block of pixels,
   * `min` and `max` keep its darkest and brightest pixel (whole colours, so
   * thin text and highlights survive), and `max` has alpha 255 where the
   * block has a clipped channel. `camera` is a small view of the whole
   * camera frame, for following exposure in the screen's surroundings.
   *
   * `requestStats` queues them after `render` without stalling, and
   * `takeStats` returns them once the GPU is done (null until then).
   * `readStats` waits for them (it stalls the GPU; use it rarely). With
   * `keep`, `readKept` gives the full image they were made from.
   */
  requestStats(keep = false): boolean {
    if (this.warped.width === 0 || this.statsReader.pending) return false;
    const width = Math.min(STATS_WIDTH, this.warped.width);
    const height = Math.max(1, Math.round((width * this.warped.height) / this.warped.width));
    const cameraWidth = Math.min(CAMERA_VIEW_WIDTH, width);
    const cameraHeight = Math.max(
      1,
      Math.round((cameraWidth * this.video.height) / this.video.width),
    );
    this.stats.resize(width, 3 * height + cameraHeight);
    this.warped.useMipmaps(true);
    const rows = (i: number) => ({ x: 0, y: i * height, width, height });
    this.copy.run(this.stats, (p) => p.texture('uImage', this.warped.texture), rows(0));
    for (const [i, max] of [
      [1, 0],
      [2, 1],
    ] as const) {
      this.extremes.run(
        this.stats,
        (p) => {
          p.texture('uImage', this.warped.texture);
          p.float('uMax', max);
          p.vec2('uBlock', this.warped.width / width, this.warped.height / height);
        },
        rows(i),
      );
    }
    this.area.run(
      this.stats,
      (p) => {
        p.texture('uImage', this.video.texture);
        p.vec2('uBlock', 1 / cameraWidth, 1 / cameraHeight);
      },
      { x: 0, y: 3 * height, width: cameraWidth, height: cameraHeight },
    );
    if (keep) {
      this.kept.resize(this.warped.width, this.warped.height);
      this.copy.run(this.kept, (p) => p.texture('uImage', this.warped.texture));
    }
    this.statsReader.start(this.stats);
    this.statsSize = { width, height, cameraWidth, cameraHeight };
    return true;
  }

  takeStats(wait = false): Stats | null {
    const bytes = this.statsReader.poll(wait);
    if (!bytes) return null;
    const { width, height, cameraWidth, cameraHeight } = this.statsSize;
    const n = width * height * 4;
    // The camera view is narrower than the target: gather its rows.
    const camera = new Uint8Array(cameraWidth * cameraHeight * 4);
    for (let y = 0; y < cameraHeight; y++) {
      const from = 3 * n + y * width * 4;
      camera.set(bytes.subarray(from, from + cameraWidth * 4), y * cameraWidth * 4);
    }
    return {
      camera: { width: cameraWidth, height: cameraHeight, rgba: camera },
      width,
      height,
      rgba: bytes.subarray(0, n),
      min: bytes.subarray(n, 2 * n),
      max: bytes.subarray(2 * n, 3 * n),
    };
  }

  readStats(): Stats | null {
    this.statsReader.poll(true);
    return this.requestStats() ? this.takeStats(true) : null;
  }

  /**
   * The straightened (and, if enabled, enhanced and super-resolved) image
   * as last presented, as RGBA bytes with row 0 at the top. Call after `render`;
   * this stalls the GPU, so use it only on demand (text recognition).
   */
  readOutput(): { width: number; height: number; rgba: Uint8Array } | null {
    const target = this.lastOutput;
    if (!target || target.width === 0) return null;
    return { width: target.width, height: target.height, rgba: target.read() };
  }

  /**
   * The straightened image just as the camera saw it, of the frame that
   * `requestStats(true)` was last called for: by the time statistics arrive,
   * newer frames may show something else. Its blur is the camera's own,
   * whatever the settings. Stalls the GPU.
   */
  readKept(): { width: number; height: number; rgba: Uint8Array } | null {
    const { width, height } = this.kept;
    return width <= 1 ? null : { width, height, rgba: this.kept.read() }; // (1×1 once released)
  }

  /** Free the memory of the kept image. */
  releaseKept(): void {
    this.kept.release();
  }

  /**
   * The straightened image of the last frame without the clean-up steps, in
   * colour like the output. Stalls the GPU.
   */
  readPlain(): { width: number; height: number; rgba: Uint8Array } | null {
    if (this.warped.width === 0) return null;
    let from = this.warped;
    if (this.enhancement.enabled) {
      this.plain.resize(this.warped.width, this.warped.height);
      this.correctColor(this.warped, this.plain);
      from = this.plain;
    }
    const out = { width: from.width, height: from.height, rgba: from.read() };
    this.plain.release();
    return out;
  }

  /** Show this image instead of the last output (after a lost context, while paused). */
  setOutput(image: { width: number; height: number; rgba: Uint8Array }, aspect: number): void {
    this.sharpened.write(image.width, image.height, image.rgba);
    this.lastOutput = this.sharpened;
    this.aspect = aspect;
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

  /** Upload calibration maps to textures when they change. */
  private uploadMaps(maps: CalibrationMaps): void {
    const prev = this.uploadedMaps;
    if (
      prev &&
      prev.white === maps.white &&
      prev.black === maps.black &&
      prev.curve === maps.curve
    ) {
      return;
    }
    const gl = this.gl;
    const upload = (tex: WebGLTexture, width: number, height: number, rgb: Float32Array) => {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB16F, width, height, 0, gl.RGB, gl.FLOAT, rgb);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    };
    upload(this.mapTextures.white, maps.white.width, maps.white.height, maps.white.data);
    upload(this.mapTextures.black, maps.black.width, maps.black.height, maps.black.data);
    const curve = maps.curve ?? new Float32Array([0, 0, 0, 1, 1, 1]);
    upload(this.mapTextures.curve, curve.length / 3, 1, curve);
    this.uploadedMaps = maps;
  }

  dispose(): void {
    for (const p of [
      this.warp,
      this.temporal,
      this.chroma,
      this.color,
      this.sharpen,
      this.copy,
      this.extremes,
      this.area,
      this.present,
      this.overlayPass,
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
      this.plain,
      this.kept,
      this.stats,
    ]) {
      t.dispose();
    }
    this.statsReader.dispose();
    this.sr?.dispose();
    this.gl.deleteTexture(this.overlayTexture);
    for (const t of Object.values(this.mapTextures)) this.gl.deleteTexture(t);
    this.video.dispose();
  }
}
