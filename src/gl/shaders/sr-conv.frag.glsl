#version 300 es
// Super-resolution, later layers: CReLU of the 4 input features (their
// positive and negative parts, 8 channels) through a 3×3 convolution into 4
// outputs. The last layer's outputs are the 2×2 sub-pixel residuals.
precision highp float;

uniform sampler2D uFeatures;
uniform mat4 uW[18];  // per tap: [positive part, negative part], column = input channel
uniform vec4 uB;

out vec4 outColor;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 last = textureSize(uFeatures, 0) - 1;
  vec4 acc = uB;
  for (int ky = 0; ky < 3; ky++) {
    for (int kx = 0; kx < 3; kx++) {
      ivec2 q = clamp(p + ivec2(kx - 1, ky - 1), ivec2(0), last);
      vec4 v = texelFetch(uFeatures, q, 0);
      int t = 2 * (ky * 3 + kx);
      acc += uW[t] * max(v, 0.0) + uW[t + 1] * max(-v, 0.0);
    }
  }
  outColor = acc;
}
