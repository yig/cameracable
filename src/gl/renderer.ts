import { squareToQuad, type Quad } from '../geometry/homography';
import { fitRect, outputSize } from '../geometry/layout';
import { averageSides, roughAspect, toPixels } from '../geometry/quad';
import { Pass } from './pass';
import presentSource from './shaders/present.frag.glsl?raw';
import warpSource from './shaders/warp.frag.glsl?raw';
import { RenderTarget, VideoTexture } from './target';

const MAX_OUTPUT = 3840;

export interface Frame {
  video: HTMLVideoElement;
  /** Screen corners, normalized video coordinates, TL TR BR BL. */
  quad: Quad;
  /** Output width / height; defaults to a rough estimate from the quad. */
  aspect?: number;
}

/**
 * The per-frame GPU pipeline: camera texture → warp → (later: filters) →
 * canvas. See docs/ARCHITECTURE.md for the planned passes.
 */
export class Renderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly video: VideoTexture;
  private readonly warped: RenderTarget;
  private readonly warp: Pass;
  private readonly present: Pass;
  private readonly maxOutput: number;
  /** Aspect ratio of the last rendered output. */
  aspect = 16 / 9;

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
    this.warp = new Pass(gl, warpSource, 'warp');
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

    this.resizeCanvas();
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const rect = fitRect(gl.drawingBufferWidth, gl.drawingBufferHeight, this.aspect);
    this.present.run(null, (p) => p.texture('uImage', this.warped.texture), rect);
    return true;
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
    this.warp.dispose();
    this.present.dispose();
    this.warped.dispose();
    this.video.dispose();
  }
}
