#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uWaterfall;
uniform sampler2D uGapMask;
uniform sampler2D uPalette;
uniform float uWriteRow;
uniform float uRows;
uniform float uVisibleRows;
uniform float uValidRows;
uniform float uPersistence;
uniform float uBlackPoint;
uniform float uWhitePoint;
uniform float uGamma;
uniform int uLogScale;
uniform float uLogMinNorm;
uniform vec2 uZoomRange;

const int MAX_HORIZONTAL_TAPS = 16;
const int MAX_VERTICAL_TAPS = 8;

float mapFrequency(float x) {
  if (uLogScale == 0) {
    return x;
  }

  float minNorm = clamp(uLogMinNorm, 0.00001, 0.99);
  return minNorm * pow(1.0 / minNorm, clamp(x, 0.0, 1.0));
}

int rowIndexForAge(float ageRows) {
  float row = mod(uWriteRow - 1.0 - floor(ageRows + 0.5) + uRows * 4.0, uRows);
  return int(floor(row));
}


float gapAtRow(int rowIndex) {
  return texelFetch(uGapMask, ivec2(0, rowIndex), 0).r;
}

float sampleGapMask(float ageRows) {
  float rowSpan = max(1.0, abs(dFdy(ageRows)));
  if (rowSpan <= 1.25) {
    return gapAtRow(rowIndexForAge(ageRows));
  }

  int tapCount = int(clamp(ceil(rowSpan), 2.0, float(MAX_VERTICAL_TAPS)));
  float halfSpan = max(0.5, rowSpan * 0.5);
  float maximum = 0.0;

  for (int tap = 0; tap < MAX_VERTICAL_TAPS; tap += 1) {
    if (tap >= tapCount) {
      break;
    }

    float fraction = tapCount > 1 ? float(tap) / float(tapCount - 1) : 0.5;
    float sampleAge = max(0.0, ageRows + mix(-halfSpan, halfSpan, fraction));
    if (sampleAge >= uValidRows) {
      continue;
    }
    maximum = max(maximum, gapAtRow(rowIndexForAge(sampleAge)));
  }

  return maximum;
}

float sampleLinearAtRow(float x, int rowIndex) {
  ivec2 dimensions = textureSize(uWaterfall, 0);
  int width = max(dimensions.x, 1);
  float position = clamp(x, 0.0, 1.0) * float(max(width - 1, 0));
  int leftBin = int(floor(position));
  int rightBin = min(leftBin + 1, width - 1);
  float fraction = fract(position);
  float left = texelFetch(uWaterfall, ivec2(leftBin, rowIndex), 0).r;
  float right = texelFetch(uWaterfall, ivec2(rightBin, rowIndex), 0).r;
  return mix(left, right, fraction);
}

float sampleFrequencyRangeAtRow(float x, int rowIndex, float sourceSpan) {
  ivec2 dimensions = textureSize(uWaterfall, 0);
  int width = max(dimensions.x, 1);

  if (sourceSpan <= 1.25) {
    return sampleLinearAtRow(x, rowIndex);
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
    float value = texelFetch(uWaterfall, ivec2(bin, rowIndex), 0).r;
    total += value;
    maximum = max(maximum, value);
  }

  float average = total / float(max(tapCount, 1));
  return mix(average, maximum, 0.68);
}

// Interpolate display pixels in age order, not texture order: adjacent rows
// in time can straddle the circular buffer's last and first texture row.
float sampleWaterfallAge(float x, float ageRows, float sourceSpan) {
  float age = clamp(ageRows, 0.0, max(0.0, uValidRows - 1.0));
  float younger = floor(age);
  float blend = fract(age);
  float level = sampleFrequencyRangeAtRow(x, rowIndexForAge(younger), sourceSpan);
  if (blend <= 0.0) {
    return level;
  }
  float olderLevel = sampleFrequencyRangeAtRow(x, rowIndexForAge(younger + 1.0), sourceSpan);
  return mix(level, olderLevel, blend);
}

float sampleWaterfall(float x, float ageRows) {
  ivec2 dimensions = textureSize(uWaterfall, 0);
  float sourceSpan = max(1.0, abs(dFdx(x)) * float(max(dimensions.x - 1, 1)));
  float rowSpan = max(1.0, abs(dFdy(ageRows)));
  if (rowSpan <= 1.25) {
    return sampleWaterfallAge(x, ageRows, sourceSpan);
  }

  // When several history rows map to one output pixel, combine mean and max.
  // The mean keeps noise texture stable; the max prevents short bursts from
  // disappearing during vertical downsampling.
  int tapCount = int(clamp(ceil(rowSpan), 2.0, float(MAX_VERTICAL_TAPS)));
  float halfSpan = max(0.5, rowSpan * 0.5);
  float total = 0.0;
  float maximum = 0.0;
  int validTapCount = 0;

  for (int tap = 0; tap < MAX_VERTICAL_TAPS; tap += 1) {
    if (tap >= tapCount) {
      break;
    }

    float fraction = tapCount > 1 ? float(tap) / float(tapCount - 1) : 0.5;
    float sampleAge = max(0.0, ageRows + mix(-halfSpan, halfSpan, fraction));
    if (sampleAge >= uValidRows) {
      continue;
    }

    float value = sampleFrequencyRangeAtRow(x, rowIndexForAge(sampleAge), sourceSpan);
    total += value;
    maximum = max(maximum, value);
    validTapCount += 1;
  }

  if (validTapCount == 0) {
    return 0.0;
  }

  float average = total / float(validTapCount);
  return mix(average, maximum, 0.58);
}

void main() {
  float x = mix(uZoomRange.x, uZoomRange.y, mapFrequency(vUv.x));
  float ageNorm = 1.0 - vUv.y;
  float visibleRows = clamp(uVisibleRows, 1.0, uRows);
  float ageRows = ageNorm * max(visibleRows - 1.0, 0.0);

  vec3 background = texture(uPalette, vec2(0.0, 0.5)).rgb * 0.72;
  if (uValidRows < 1.0 || ageRows >= uValidRows) {
    fragColor = vec4(background, 1.0);
    return;
  }

  float gapMask = sampleGapMask(ageRows);
  float amp = sampleWaterfall(x, ageRows);
  // Gaps are tracked for diagnostics, but the renderer repeats the preceding
  // valid row instead of drawing a synthetic line over the RF display.
  amp *= step(gapMask, 1.5);

  float blackPoint = clamp(uBlackPoint, 0.0, 0.98);
  float whitePoint = clamp(uWhitePoint, blackPoint + 0.001, 1.0);
  float contrast = smoothstep(blackPoint, whitePoint, amp);
  float intensity = pow(clamp(contrast, 0.0, 1.0), max(0.05, uGamma));

  float persistence = clamp(uPersistence, 0.0, 1.0);
  float fadeSlope = mix(8.0, 0.65, persistence);
  intensity *= exp(-ageNorm * fadeSlope);

  vec3 color = texture(uPalette, vec2(clamp(intensity, 0.0, 1.0), 0.5)).rgb;
  fragColor = vec4(color * (0.72 + intensity * 0.28), 1.0);
}
