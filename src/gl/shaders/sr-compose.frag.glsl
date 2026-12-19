#version 300 es
// Super-resolution, output at twice the size: bilinear upsampling of the
// image plus the network's brightness residual for this sub-pixel (channel
// 2·row + column of its 2×2 block, as PyTorch's pixel shuffle orders them).
precision highp float;

uniform sampler2D uImage;     // the low-resolution colour image
uniform sampler2D uResidual;  // last layer: 4 sub-pixel residuals per texel

out vec4 outColor;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 size = vec2(textureSize(uImage, 0) * 2);
  vec3 base = textureLod(uImage, (vec2(p) + 0.5) / size, 0.0).rgb;
  vec4 r = texelFetch(uResidual, p / 2, 0);
  int c = (p.y % 2) * 2 + (p.x % 2);
  float d = c == 0 ? r.x : c == 1 ? r.y : c == 2 ? r.z : r.w;
  outColor = vec4(clamp(base + d, 0.0, 1.0), 1.0);
}
