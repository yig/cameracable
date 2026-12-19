#version 300 es
// Colour correction in linear light:
//   1. per-channel white-balance gains, capped at the camera's clip level
//      (1) so clipped highlights come out neutral, as raw converters do,
//   2. divide by the screen's smooth brightness falloff (flat field),
//   3. levels: map [black, white] to [0, 1].
precision highp float;

uniform sampler2D uImage;
uniform vec3 uGains;
uniform float uBlack;
uniform float uWhite;
// Brightness falloff: c0 + c1 u + c2 v + c3 u² + c4 uv + c5 v² (u, v in 0..1).
uniform float uField[6];

in vec2 vUv;
out vec4 outColor;

vec3 toLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}

vec3 toSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
  vec3 c = toLinear(texture(uImage, vUv).rgb);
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
