#version 300 es
// One direction of an edge-aware smoothing against moiré (run horizontally,
// then vertically). A camera turns a screen's pixel grid into moiré:
// rainbow bands in chroma and faint light/dark ripples in brightness.
//   - Chroma is smoothed over neighbours of similar brightness, so colour
//     does not bleed across the edges of text or shapes.
//   - Brightness is smoothed only over neighbours within a few percent of
//     it: moiré ripples are that small, while text and shape edges are far
//     larger steps and stay sharp.
precision highp float;

uniform sampler2D uImage;
uniform vec2 uStep;      // one tap, in UV units, along the filter direction
uniform float uStrength; // chroma smoothing, 0 = off, 1 = full
uniform float uLuma;     // brightness ripple smoothing, 0 = off, 1 = full

in vec2 vUv;
out vec4 outColor;

// Reads are 1.5 taps apart, reaching 12 taps. At 2 apart (fewer reads still),
// ripples with a period of the spacing came through at projector sizes.
const int RADIUS = 8;
const float SPACING = 1.5;    // in taps
const float SIGMA_S = 4.0;    // spatial, in reads
const float SIGMA_R = 0.08;   // brightness similarity for chroma
const float SIGMA_L = 0.05;   // relative brightness similarity for brightness

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  vec3 c0 = texture(uImage, vUv).rgb;
  float y0 = luma(c0);
  // Moiré modulates light multiplicatively, so compare brightness relatively.
  float rel = 1.0 / max(y0, 0.05);
  vec3 chroma = vec3(0.0);
  float wsum = 0.0;
  float ysum = 0.0;
  float lsum = 0.0;
  for (int k = -RADIUS; k <= RADIUS; k++) {
    vec3 c = texture(uImage, vUv + float(k) * SPACING * uStep).rgb;
    float y = luma(c);
    float dyv = y - y0;
    float ws = -float(k * k) / (2.0 * SIGMA_S * SIGMA_S);
    float w = exp(ws - dyv * dyv / (2.0 * SIGMA_R * SIGMA_R));
    chroma += w * (c - y);
    wsum += w;
    float dl = dyv * rel;
    float wl = exp(ws - dl * dl / (2.0 * SIGMA_L * SIGMA_L));
    ysum += wl * y;
    lsum += wl;
  }
  float y1 = mix(y0, ysum / lsum, uLuma);
  vec3 smoothed = y1 + mix(c0 - y0, chroma / wsum, uStrength);
  outColor = vec4(clamp(smoothed, 0.0, 1.0), 1.0);
}
