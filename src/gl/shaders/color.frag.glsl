#version 300 es
// Colour correction in linear light. Two modes:
//
// Estimated (uMapped = false), from the content:
//   1. per-channel white-balance gains, capped at the camera's clip level
//      (1) so clipped highlights come out neutral, as raw converters do,
//   2. divide by the screen's smooth brightness falloff (flat field),
//   3. levels: map [black, white] to [0, 1].
//
// Calibrated (uMapped = true), from the calibration page (src/calibration/):
//   1. per pixel and channel, map the camera's reading of the screen's black
//      and white there to 0 and 1 (uBlackMap, uWhiteMap; uExposure follows
//      exposure changes when the camera could not be locked),
//   2. the measured tone curve (uCurve, CURVE_POINTS × 1, RGB), if any,
//   3. the measured colour matrix.
precision highp float;

uniform sampler2D uImage;
uniform vec3 uGains;
uniform float uBlack;
uniform float uWhite;
// Brightness falloff: c0 + c1 u + c2 v + c3 u² + c4 uv + c5 v² (u, v in 0..1).
uniform float uField[6];

uniform bool uMapped;
uniform sampler2D uWhiteMap;
uniform sampler2D uBlackMap;
uniform float uExposure;
uniform bool uUseCurve;
uniform sampler2D uCurve;
uniform float uCurvePoints;
uniform mat3 uMatrix;

in vec2 vUv;
out vec4 outColor;

vec3 toLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}

vec3 toSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

vec3 curve(vec3 c) {
  // Texel centres sit at (i + 0.5) / n for sample i of n.
  vec3 x = (c * (uCurvePoints - 1.0) + 0.5) / uCurvePoints;
  return vec3(texture(uCurve, vec2(x.r, 0.5)).r, texture(uCurve, vec2(x.g, 0.5)).g,
              texture(uCurve, vec2(x.b, 0.5)).b);
}

void main() {
  vec3 c = toLinear(texture(uImage, vUv).rgb);
  if (uMapped) {
    vec3 k = texture(uBlackMap, vUv).rgb;
    vec3 w = texture(uWhiteMap, vUv).rgb;
    c = clamp((c / uExposure - k) / max(w - k, vec3(1e-3)), 0.0, 1.0);
    if (uUseCurve) c = curve(c);
    c = uMatrix * c;
    outColor = vec4(toSrgb(clamp(c, 0.0, 1.0)), 1.0);
    return;
  }
  float u = vUv.x;
  float v = vUv.y;
  float field = uField[0] + uField[1] * u + uField[2] * v + uField[3] * u * u + uField[4] * u * v +
                uField[5] * v * v;
  // Gains are at least 1, so this caps exactly the channels pushed past clip.
  c = min(c * uGains, vec3(1.0));
  c /= clamp(field, 0.3, 1.5);
  c = (c - uBlack) / max(uWhite - uBlack, 1e-3);
  outColor = vec4(toSrgb(clamp(c, 0.0, 1.0)), 1.0);
}
