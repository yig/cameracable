#version 300 es
// Draw a premultiplied-alpha overlay (sharp text) over the presented image;
// blending is set up by the caller. Flipped like the present pass.
precision highp float;

uniform sampler2D uImage;

in vec2 vUv;
out vec4 outColor;

void main() {
  outColor = texture(uImage, vec2(vUv.x, 1.0 - vUv.y));
}
