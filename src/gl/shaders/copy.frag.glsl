#version 300 es
// Copy a texture into another target (no flip). Drawing into a smaller
// target with a mipmapped source averages pixels instead of skipping them.
precision highp float;

uniform sampler2D uImage;

in vec2 vUv;
out vec4 outColor;

void main() {
  outColor = vec4(texture(uImage, vUv).rgb, 1.0);
}
