import { Pass } from './pass';
import { SR_WEIGHTS } from './sr-weights';
import type { SrWeights } from './sr-reference';
import { RenderTarget } from './target';
import composeSource from './shaders/sr-compose.frag.glsl?raw';
import convSource from './shaders/sr-conv.frag.glsl?raw';
import firstSource from './shaders/sr-first.frag.glsl?raw';

/**
 * ×2 super-resolution for screen content: a tiny CNN (tools/sr/, about 1,800
 * weights) trained on synthetic text and UI degraded like camera footage.
 * It runs as one pass per layer at the input size, each reading the previous
 * layer's 4 features from one half-float texture, then a pass at twice the
 * size adds the predicted brightness detail to bilinear upsampling.
 * src/gl/sr-reference.ts is the same computation on the CPU, for tests.
 */
export class SuperResolution {
  private readonly first: Pass;
  private readonly conv: Pass;
  private readonly compose: Pass;
  private readonly features: [RenderTarget, RenderTarget];
  /** The upscaled image, mipmapped for the present pass. */
  readonly output: RenderTarget;

  /** Needs half-float render targets for the signed features. */
  static supported(gl: WebGL2RenderingContext): boolean {
    return gl.getExtension('EXT_color_buffer_float') !== null;
  }

  constructor(
    gl: WebGL2RenderingContext,
    private readonly weights: SrWeights = SR_WEIGHTS,
  ) {
    this.first = new Pass(gl, firstSource, 'sr-first');
    this.conv = new Pass(gl, convSource, 'sr-conv');
    this.compose = new Pass(gl, composeSource, 'sr-compose');
    this.features = [new RenderTarget(gl, false, true), new RenderTarget(gl, false, true)];
    this.output = new RenderTarget(gl, true);
  }

  /** Upscale `input` to twice its size; returns `output`. */
  run(input: RenderTarget): RenderTarget {
    const { width, height } = input;
    for (const f of this.features) f.resize(width, height);
    let [src, dst] = this.features;
    this.first.run(src, (p) => {
      p.texture('uImage', input.texture);
      p.vec4s('uW', this.weights.first.w);
      p.vec4s('uB', this.weights.first.b);
    });
    for (const layer of this.weights.layers) {
      const from = src;
      this.conv.run(dst, (p) => {
        p.texture('uFeatures', from.texture);
        p.mat4s('uW', layer.w);
        p.vec4s('uB', layer.b);
      });
      [src, dst] = [dst, src];
    }
    this.output.resize(width * 2, height * 2);
    const residual = src;
    this.compose.run(this.output, (p) => {
      p.texture('uImage', input.texture);
      p.texture('uResidual', residual.texture);
    });
    this.output.updateMipmaps();
    return this.output;
  }

  /** Free the image memory while super-resolution is not in use. */
  release(): void {
    for (const t of [...this.features, this.output]) t.release();
  }

  dispose(): void {
    for (const p of [this.first, this.conv, this.compose]) p.dispose();
    for (const t of [...this.features, this.output]) t.dispose();
  }
}
