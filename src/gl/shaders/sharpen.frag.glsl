#version 300 es
// Sharpening without halos: an unsharp mask (the pixel pushed away from its
// 5×5 binomial blur) whose result is clamped to the range of its nearby
// neighbourhood, plus a little slack. Edge ramps the camera blurred get
// steeper and thin strokes regain contrast, while overshoot stays small, so
// text gets crisper without bright rims, and noise in flat areas, being
// small, stays small.
precision highp float;

uniform sampler2D uImage;
uniform vec2 uTexel;     // one pixel in UV units
uniform float uAmount;   // 0 = off (plain copy), 1 = strongest

in vec2 vUv;
out vec4 outColor;

void main() {
  vec3 c = texture(uImage, vUv).rgb;
  if (uAmount <= 0.0) {
    outColor = vec4(c, 1.0);
    return;
  }
  // 5×5 binomial blur; range of the 13-pixel diamond around it for the clamp.
  const float B[5] = float[5](1.0, 4.0, 6.0, 4.0, 1.0);
  vec3 blur = vec3(0.0);
  vec3 mn = c;
  vec3 mx = c;
  for (int dy = -2; dy <= 2; dy++) {
    for (int dx = -2; dx <= 2; dx++) {
      vec3 s = texture(uImage, vUv + vec2(float(dx), float(dy)) * uTexel).rgb;
      blur += s * B[dx + 2] * B[dy + 2];
      if (abs(dx) + abs(dy) <= 2) {
        mn = min(mn, s);
        mx = max(mx, s);
      }
    }
  }
  blur /= 256.0;
  vec3 sharp = c + 4.0 * uAmount * (c - blur);
  // Allow a little overshoot: thin strokes the blur turned grey can only
  // get their contrast back by going beyond their neighbours' range.
  vec3 slack = 0.3 * uAmount * (mx - mn);
  outColor = vec4(clamp(sharp, mn - slack, mx + slack), 1.0);
}
