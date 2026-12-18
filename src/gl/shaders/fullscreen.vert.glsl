#version 300 es
// One triangle covering the viewport; no vertex buffers needed.
// vUv runs 0..1 with (0,0) at the bottom-left of the render target.
out vec2 vUv;

void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
