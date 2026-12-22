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
  // 5×5 binomial blur (1 4 6 4 1 along each axis), and the range of the
  // 13-pixel diamond in it for the clamp. The diamond needs its pixels one by
  // one; the three outside it in each corner come in one bilinear read
  // together with the diamond's own corner, placed by their weights (4 to 1).
  vec3 blur = 36.0 * c;
  vec3 mn = c;
  vec3 mx = c;
  for (int i = 0; i < 4; i++) {
    vec2 axis = i == 0 ? vec2(1, 0) : i == 1 ? vec2(-1, 0) : i == 2 ? vec2(0, 1) : vec2(0, -1);
    vec2 diagonal = vec2(axis.x - axis.y, axis.x + axis.y);
    vec3 near = texture(uImage, vUv + axis * uTexel).rgb;
    vec3 far = texture(uImage, vUv + 2.0 * axis * uTexel).rgb;
    vec3 corner = texture(uImage, vUv + diagonal * uTexel).rgb;
    blur += 24.0 * near + 6.0 * far + 25.0 * texture(uImage, vUv + 1.2 * diagonal * uTexel).rgb;
    mn = min(mn, min(near, min(far, corner)));
    mx = max(mx, max(near, max(far, corner)));
  }
  blur /= 256.0;
  vec3 sharp = c + 4.0 * uAmount * (c - blur);
  // Allow a little overshoot: thin strokes the blur turned grey can only
  // get their contrast back by going beyond their neighbours' range.
  vec3 slack = 0.3 * uAmount * (mx - mn);
  outColor = vec4(clamp(sharp, mn - slack, mx + slack), 1.0);
}
