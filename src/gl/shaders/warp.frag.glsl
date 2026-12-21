#version 300 es
// Straighten the screen: for each output pixel, find where it lies in the
// camera image through the homography and sample there (bicubic).
//
// Texture convention: row 0 of every texture is the TOP of the image, so in
// offscreen passes vUv is already image coordinates with a top-left origin.
precision highp float;

uniform sampler2D uSource;      // camera frame, LINEAR filtering
uniform vec2 uSourceSize;       // camera frame size in pixels
uniform mat3 uHomography;       // unit square -> quad, normalized video coords

in vec2 vUv;
out vec4 outColor;

// Catmull-Rom bicubic using 9 bilinear taps.
vec4 sampleBicubic(sampler2D tex, vec2 uv, vec2 size) {
  vec2 pos = uv * size;
  vec2 p1 = floor(pos - 0.5) + 0.5;
  vec2 f = pos - p1;

  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);

  vec2 w12 = w1 + w2;
  vec2 p0 = (p1 - 1.0) / size;
  vec2 p3 = (p1 + 2.0) / size;
  vec2 p12 = (p1 + w2 / w12) / size;

  vec4 c = vec4(0.0);
  c += texture(tex, vec2(p0.x, p0.y)) * w0.x * w0.y;
  c += texture(tex, vec2(p12.x, p0.y)) * w12.x * w0.y;
  c += texture(tex, vec2(p3.x, p0.y)) * w3.x * w0.y;
  c += texture(tex, vec2(p0.x, p12.y)) * w0.x * w12.y;
  c += texture(tex, vec2(p12.x, p12.y)) * w12.x * w12.y;
  c += texture(tex, vec2(p3.x, p12.y)) * w3.x * w12.y;
  c += texture(tex, vec2(p0.x, p3.y)) * w0.x * w3.y;
  c += texture(tex, vec2(p12.x, p3.y)) * w12.x * w3.y;
  c += texture(tex, vec2(p3.x, p3.y)) * w3.x * w3.y;
  return clamp(c, 0.0, 1.0);
}

void main() {
  vec3 p = uHomography * vec3(vUv, 1.0);
  vec2 uv = p.xy / p.z;
  if (p.z <= 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) {
    outColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  // Footprint of this output pixel in camera pixels. Where the warp shrinks
  // the image (the near side of a tilted screen), a single sample would
  // alias and add moiré of our own, so average n×n samples spread over the
  // footprint instead (n ≤ 4).
  vec2 src = uv * uSourceSize;
  vec2 dx = dFdx(src);
  vec2 dy = dFdy(src);
  float footprint = max(length(dx), length(dy));
  if (footprint <= 1.0) {
    outColor = vec4(sampleBicubic(uSource, uv, uSourceSize).rgb, 1.0);
    return;
  }
  int n = footprint < 2.0 ? 2 : footprint < 3.0 ? 3 : 4;
  vec3 sum = vec3(0.0);
  for (int j = 0; j < 4; j++) {
    if (j >= n) break;
    for (int i = 0; i < 4; i++) {
      if (i >= n) break;
      vec2 o = (vec2(i, j) + 0.5) / float(n) - 0.5;
      sum += texture(uSource, (src + o.x * dx + o.y * dy) / uSourceSize).rgb;
    }
  }
  outColor = vec4(sum / float(n * n), 1.0);
}
