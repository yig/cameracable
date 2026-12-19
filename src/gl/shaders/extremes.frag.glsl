#version 300 es
// Min or max filter for downsampling the warped image to the statistics
// size. Each output pixel covers a block of input texels and keeps the whole
// colour of the darkest (uMax = 0) or brightest (uMax = 1) texel, chosen by
// luma. Channels are never mixed between texels, so the colour is one that
// was really on the screen. Alpha is 1 when any texel in the block has a
// channel at the camera's clip level, so selection cannot hide clipping.
precision highp float;

uniform sampler2D uImage;
uniform float uMax;
// Input texels per output pixel (x, y).
uniform vec2 uBlock;

in vec2 vUv;
out vec4 outColor;

const int MAX_SAMPLES = 16;

vec3 toLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}

void main() {
  ivec2 size = textureSize(uImage, 0);
  // Block covered by this output pixel, in input texels.
  ivec2 block = max(ivec2(1), ivec2(ceil(uBlock)));
  ivec2 origin = ivec2(floor(vUv * vec2(size) - uBlock * 0.5 + 0.5));
  // Sample at most MAX_SAMPLES × MAX_SAMPLES texels, evenly spread.
  ivec2 stride = max(ivec2(1), (block + MAX_SAMPLES - 1) / MAX_SAMPLES);

  float best = uMax > 0.5 ? -1.0 : 2.0;
  vec3 chosen = vec3(0.0);
  float clipped = 0.0;
  for (int j = 0; j < MAX_SAMPLES; j++) {
    if (j * stride.y >= block.y) break;
    for (int i = 0; i < MAX_SAMPLES; i++) {
      if (i * stride.x >= block.x) break;
      ivec2 p = clamp(origin + ivec2(i, j) * stride, ivec2(0), size - 1);
      vec3 c = texelFetch(uImage, p, 0).rgb;
      if (max(c.r, max(c.g, c.b)) >= 254.0 / 255.0) clipped = 1.0;
      float y = dot(toLinear(c), vec3(0.2126, 0.7152, 0.0722));
      if (uMax > 0.5 ? y > best : y < best) {
        best = y;
        chosen = c;
      }
    }
  }
  outColor = vec4(chosen, clipped);
}
