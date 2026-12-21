#version 300 es
// Shrink a texture without mipmaps: each output pixel averages 8×8 taps
// spread over the block of input it covers. Used for the small view of the
// whole camera frame that calibration tracks exposure in.
precision highp float;

uniform sampler2D uImage;
uniform vec2 uBlock; // size of one output pixel in input UV units

in vec2 vUv;
out vec4 outColor;

void main() {
  vec3 sum = vec3(0.0);
  for (int j = 0; j < 8; j++) {
    for (int i = 0; i < 8; i++) {
      sum += texture(uImage, vUv + ((vec2(i, j) + 0.5) / 8.0 - 0.5) * uBlock).rgb;
    }
  }
  outColor = vec4(sum / 64.0, 1.0);
}
