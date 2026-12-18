#version 300 es
// Draw a texture to the canvas. The canvas has a bottom-left origin while our
// textures store the image top first, so flip vertically here.
precision highp float;

uniform sampler2D uImage;

in vec2 vUv;
out vec4 outColor;

void main() {
  outColor = vec4(texture(uImage, vec2(vUv.x, 1.0 - vUv.y)).rgb, 1.0);
}
