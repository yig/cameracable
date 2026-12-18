#version 300 es
// One direction of an edge-aware chroma smoothing (run horizontally, then
// vertically). Colour moiré, the rainbow bands a camera makes of a screen's
// pixel grid, lives in chroma; brightness is left untouched. Neighbours only
// contribute where their brightness is similar, so colour does not bleed
// across the edges of text or shapes.
precision highp float;

uniform sampler2D uImage;
uniform vec2 uStep;      // one tap, in UV units, along the filter direction
uniform float uStrength; // 0 = off, 1 = full

in vec2 vUv;
out vec4 outColor;

const int RADIUS = 12;
const float SIGMA_S = 6.0;   // spatial, in taps
const float SIGMA_R = 0.08;  // brightness similarity

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  vec3 c0 = texture(uImage, vUv).rgb;
  float y0 = luma(c0);
  vec3 chroma = vec3(0.0);
  float wsum = 0.0;
  for (int k = -RADIUS; k <= RADIUS; k++) {
    vec3 c = texture(uImage, vUv + float(k) * uStep).rgb;
    float y = luma(c);
    float dyv = y - y0;
    float w = exp(-float(k * k) / (2.0 * SIGMA_S * SIGMA_S) - dyv * dyv / (2.0 * SIGMA_R * SIGMA_R));
    chroma += w * (c - y);
    wsum += w;
  }
  vec3 smoothed = y0 + chroma / wsum;
  outColor = vec4(clamp(mix(c0, smoothed, uStrength), 0.0, 1.0), 1.0);
}
