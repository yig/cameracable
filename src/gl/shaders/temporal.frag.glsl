#version 300 es
// Temporal denoising. Each output pixel sees the same patch of the screen
// every frame (the camera is still and the corners are locked), so a running
// average removes sensor noise and display flicker. Alpha stores how many
// frames are in the average. Where the content changed, the average restarts
// from the current frame, so nothing ghosts.
precision highp float;

uniform sampler2D uCurrent;
uniform sampler2D uHistory;
uniform vec2 uTexel;      // 1 / output size
uniform float uMaxFrames; // longest average
uniform float uReset;     // 1 = ignore history (corners or size changed)

in vec2 vUv;
out vec4 outColor;

// 3×3 mean, so single noisy pixels do not look like motion. Halfway between
// two pixels the texture unit returns their average, so along each axis one
// read there (weight 2/3) and one of the third pixel (1/3) cover all three:
// 4 reads instead of 9.
vec3 mean3(sampler2D t) {
  vec4 p = vUv.xyxy + vec4(0.5, 0.5, -1.0, -1.0) * uTexel.xyxy;
  return (4.0 * texture(t, p.xy).rgb + 2.0 * texture(t, p.zy).rgb + 2.0 * texture(t, p.xw).rgb +
          texture(t, p.zw).rgb) / 9.0;
}

void main() {
  vec3 cur = texture(uCurrent, vUv).rgb;
  vec4 hist = texture(uHistory, vUv);
  float count = hist.a * 255.0;
  if (uReset > 0.5 || count < 0.5) {
    outColor = vec4(cur, 1.0 / 255.0);
    return;
  }
  vec3 d = abs(mean3(uCurrent) - mean3(uHistory));
  float change = max(d.r, max(d.g, d.b));
  // Below ~3% the difference is noise; above ~8% the content changed.
  float moving = smoothstep(0.03, 0.08, change);
  float n = mix(min(count + 1.0, uMaxFrames), 1.0, moving);
  outColor = vec4(mix(hist.rgb, cur, 1.0 / n), n / 255.0);
}
