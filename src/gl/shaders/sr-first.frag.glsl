#version 300 es
// Super-resolution, first layer: a 3×3 convolution of the image's brightness
// into 4 feature channels (see src/gl/super-resolution.ts). Reads exact
// texels; edges repeat, as in training.
precision highp float;

uniform sampler2D uImage;
uniform vec4 uW[9];  // per tap (row-major 3×3): weights of the 4 outputs
uniform vec4 uB;     // biases

out vec4 outColor;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 last = textureSize(uImage, 0) - 1;
  vec4 acc = uB;
  for (int ky = 0; ky < 3; ky++) {
    for (int kx = 0; kx < 3; kx++) {
      ivec2 q = clamp(p + ivec2(kx - 1, ky - 1), ivec2(0), last);
      acc += uW[ky * 3 + kx] * dot(texelFetch(uImage, q, 0).rgb, LUMA);
    }
  }
  outColor = acc;
}
