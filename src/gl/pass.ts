import vertexSource from './shaders/fullscreen.vert.glsl?raw';
import type { RenderTarget } from './target';

/** Viewport rectangle in pixels, origin bottom-left (GL convention). */
export interface Viewport {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Called around every pass's draw, e.g. by the profiler. */
export interface PassHooks {
  before(name: string): void;
  after(name: string): void;
}

let hooks: PassHooks | null = null;

/** Install (or remove, with null) hooks around every pass's draw. */
export function setPassHooks(h: PassHooks | null): void {
  hooks = h;
}

/**
 * One full-screen fragment-shader pass: inputs are textures and uniforms,
 * output is a RenderTarget or the canvas. Self-contained by design so each
 * pass ports directly to a WGSL render or compute pass later (issue #21).
 */
export class Pass {
  private readonly program: WebGLProgram;
  private readonly locations = new Map<string, WebGLUniformLocation | null>();
  private textureUnit = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    fragmentSource: string,
    readonly name: string,
  ) {
    this.program = linkProgram(gl, vertexSource, fragmentSource, name);
  }

  /** Bind the output, run `setUniforms`, and draw. */
  run(target: RenderTarget | null, setUniforms: (pass: Pass) => void, viewport?: Viewport): void {
    const gl = this.gl;
    target?.changed();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.framebuffer ?? null);
    const vp = viewport ?? {
      x: 0,
      y: 0,
      width: target?.width ?? gl.drawingBufferWidth,
      height: target?.height ?? gl.drawingBufferHeight,
    };
    gl.viewport(vp.x, vp.y, vp.width, vp.height);
    gl.useProgram(this.program);
    this.textureUnit = 0;
    setUniforms(this);
    hooks?.before(this.name);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    hooks?.after(this.name);
  }

  texture(name: string, texture: WebGLTexture): void {
    const gl = this.gl;
    const unit = this.textureUnit++;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(this.location(name), unit);
  }

  int(name: string, v: number): void {
    this.gl.uniform1i(this.location(name), v);
  }

  float(name: string, v: number): void {
    this.gl.uniform1f(this.location(name), v);
  }

  vec3(name: string, x: number, y: number, z: number): void {
    this.gl.uniform3f(this.location(name), x, y, z);
  }

  floats(name: string, values: ArrayLike<number>): void {
    this.gl.uniform1fv(this.location(name), Array.from(values));
  }

  vec4s(name: string, values: ArrayLike<number>): void {
    this.gl.uniform4fv(this.location(name), Array.from(values));
  }

  /** Upload an array of column-major 4×4 matrices. */
  mat4s(name: string, columnMajor: ArrayLike<number>): void {
    this.gl.uniformMatrix4fv(this.location(name), false, Array.from(columnMajor));
  }

  vec2(name: string, x: number, y: number): void {
    this.gl.uniform2f(this.location(name), x, y);
  }

  /** Upload a row-major 3×3 matrix (WebGL2 transposes it for GLSL). */
  mat3(name: string, rowMajor: ArrayLike<number>): void {
    this.gl.uniformMatrix3fv(this.location(name), true, Array.from(rowMajor));
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
  }

  private location(name: string): WebGLUniformLocation | null {
    if (!this.locations.has(name)) {
      this.locations.set(name, this.gl.getUniformLocation(this.program, name));
    }
    return this.locations.get(name) ?? null;
  }
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vs: string,
  fs: string,
  name: string,
): WebGLProgram {
  const program = gl.createProgram();
  const shaders = [
    compile(gl, gl.VERTEX_SHADER, vs, name),
    compile(gl, gl.FRAGMENT_SHADER, fs, name),
  ];
  shaders.forEach((s) => gl.attachShader(program, s));
  gl.linkProgram(program);
  shaders.forEach((s) => gl.deleteShader(s));
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`Linking pass "${name}" failed: ${log}`);
  }
  return program;
}

function compile(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
  name: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Could not create shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Compiling pass "${name}" failed: ${log}`);
  }
  return shader;
}
