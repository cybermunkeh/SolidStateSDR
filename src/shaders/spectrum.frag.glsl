#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSpectrum;
uniform sampler2D uPeak;
uniform sampler2D uPalette;
uniform int uLogScale;
uniform int uShowPeaks;
uniform float uLogMinNorm;
uniform vec2 uZoomRange;

const int MAX_HORIZONTAL_TAPS = 16;

float mapFrequency(float x) {
  if (uLogScale == 0) {
    return x;
  }

  float minNorm = clamp(uLogMinNorm, 0.00001, 0.99);
  return minNorm * pow(1.0 / minNorm, clamp(x, 0.0, 1.0));
}

float sampleLinear(sampler2D sourceTexture, float x) {
  ivec2 dimensions = textureSize(sourceTexture, 0);
  int width = max(dimensions.x, 1);
  float position = clamp(x, 0.0, 1.0) * float(max(width - 1, 0));
  int leftBin = int(floor(position));
  int rightBin = min(leftBin + 1, width - 1);
  float fraction = fract(position);
  float left = texelFetch(sourceTexture, ivec2(leftBin, 0), 0).r;
  float right = texelFetch(sourceTexture, ivec2(rightBin, 0), 0).r;
  return mix(left, right, fraction);
}

float sampleReduced(sampler2D sourceTexture, float x, float peakWeight) {
  ivec2 dimensions = textureSize(sourceTexture, 0);
  int width = max(dimensions.x, 1);
  float sourceSpan = max(1.0, abs(dFdx(x)) * float(max(width - 1, 1)));

  // When zoomed in, retain smooth horizontal interpolation without allowing
  // the texture sampler to interpolate across the waterfall time axis.
  if (sourceSpan <= 1.25) {
    return sampleLinear(sourceTexture, x);
  }

  int tapCount = int(clamp(ceil(sourceSpan), 2.0, float(MAX_HORIZONTAL_TAPS)));
  float center = clamp(x, 0.0, 1.0) * float(max(width - 1, 0));
  float halfSpan = max(0.5, sourceSpan * 0.5);
  float total = 0.0;
  float maximum = 0.0;

  for (int tap = 0; tap < MAX_HORIZONTAL_TAPS; tap += 1) {
    if (tap >= tapCount) {
      break;
    }

    float fraction = tapCount > 1 ? float(tap) / float(tapCount - 1) : 0.5;
    float samplePosition = clamp(center + mix(-halfSpan, halfSpan, fraction), 0.0, float(width - 1));
    int bin = int(floor(samplePosition + 0.5));
    float value = texelFetch(sourceTexture, ivec2(bin, 0), 0).r;
    total += value;
    maximum = max(maximum, value);
  }

  float average = total / float(max(tapCount, 1));
  return mix(average, maximum, clamp(peakWeight, 0.0, 1.0));
}

void main() {
  float x = mix(uZoomRange.x, uZoomRange.y, mapFrequency(vUv.x));
  float y = 1.0 - vUv.y;

  // Mean/max reduction keeps narrow carriers visible when many FFT bins map
  // to one display pixel. A pure point sample would make those carriers
  // flicker or disappear depending on pixel alignment.
  float spectrum = sampleReduced(uSpectrum, x, 0.68);
  float peak = sampleReduced(uPeak, x, 1.0);

  float line = 1.0 - smoothstep(0.0, 0.008, abs(y - spectrum));
  float glow = 1.0 - smoothstep(0.0, 0.08, abs(y - spectrum));
  float fill = (y <= spectrum) ? 1.0 : 0.0;

  vec3 base = vec3(0.003, 0.005, 0.01);
  vec3 color = texture(uPalette, vec2(clamp(spectrum, 0.0, 1.0), 0.5)).rgb;

  vec3 outColor = base + color * (line * 1.3 + glow * 0.42 + fill * 0.17);

  if (uShowPeaks == 1) {
    float peakLine = 1.0 - smoothstep(0.0, 0.006, abs(y - peak));
    outColor += vec3(1.0, 0.95, 0.78) * peakLine * 0.9;
  }

  fragColor = vec4(min(outColor, vec3(1.0)), 1.0);
}
