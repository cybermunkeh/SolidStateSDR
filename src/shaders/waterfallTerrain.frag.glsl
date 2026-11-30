#version 300 es
precision highp float;

in float vLevel;
in float vAge;
out vec4 fragColor;

uniform sampler2D uPalette;
uniform float uPersistence;

void main() {
  float fadeSlope = mix(8.0, 0.65, clamp(uPersistence, 0.0, 1.0));
  float intensity = vLevel * exp(-vAge * fadeSlope);
  vec3 color = texture(uPalette, vec2(clamp(intensity, 0.0, 1.0), 0.5)).rgb;
  float depthShade = mix(1.0, 0.42, vAge);
  fragColor = vec4(color * depthShade * (0.5 + intensity * 0.5), 1.0);
}
