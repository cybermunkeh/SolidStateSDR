#version 300 es
precision highp float;

layout(location = 0) in vec2 aGrid;

uniform sampler2D uWaterfall;
uniform sampler2D uGapMask;
uniform float uWriteRow;
uniform float uRows;
uniform float uVisibleRows;
uniform float uValidRows;
uniform float uBlackPoint;
uniform float uWhitePoint;
uniform float uGamma;
uniform int uLogScale;
uniform float uLogMinNorm;
uniform vec2 uZoomRange;
uniform float uCameraYaw;
uniform float uCameraPitch;
uniform float uCameraZoom;
uniform float uCameraPanX;
uniform float uHeightScale;
uniform float uTimeScale;

out float vLevel;
out float vAge;

float mapFrequency(float x) {
  if (uLogScale == 0) return x;
  float minNorm = clamp(uLogMinNorm, 0.00001, 0.99);
  return minNorm * pow(1.0 / minNorm, clamp(x, 0.0, 1.0));
}

int rowIndexForAge(float ageRows) {
  float row = mod(uWriteRow - 1.0 - floor(ageRows + 0.5) + uRows * 4.0, uRows);
  return int(floor(row));
}

void main() {
  float visibleRows = clamp(uVisibleRows, 1.0, uRows);
  float ageRows = aGrid.y * max(visibleRows - 1.0, 0.0);
  float sourceX = mix(uZoomRange.x, uZoomRange.y, mapFrequency(aGrid.x));
  ivec2 dimensions = textureSize(uWaterfall, 0);
  int bin = int(floor(clamp(sourceX, 0.0, 1.0) * float(max(dimensions.x - 1, 0)) + 0.5));
  int row = rowIndexForAge(ageRows);
  float isValid = step(ageRows, max(uValidRows - 1.0, 0.0));
  float gap = texelFetch(uGapMask, ivec2(0, row), 0).r;
  float amplitude = texelFetch(uWaterfall, ivec2(bin, row), 0).r * isValid * step(gap, 1.5);
  float contrast = smoothstep(clamp(uBlackPoint, 0.0, 0.98), clamp(uWhitePoint, uBlackPoint + 0.001, 1.0), amplitude);
  float height = pow(clamp(contrast, 0.0, 1.0), max(0.05, uGamma)) * 0.92 * uHeightScale;

  // Frequency = X, RF level = Y, sample-time history = Z. The vertex height
  // comes from the native R8 waterfall texture, so this is a real surface.
  float worldX = (aGrid.x - 0.5) * 2.0 + uCameraPanX;
  float worldZ = mix(0.14, 1.72, aGrid.y) * uTimeScale;
  float yawX = worldX * cos(uCameraYaw) - worldZ * sin(uCameraYaw);
  float yawZ = worldX * sin(uCameraYaw) + worldZ * cos(uCameraYaw);
  float cameraZ = height * sin(uCameraPitch) + yawZ * cos(uCameraPitch) + uCameraZoom;
  float cameraY = height * cos(uCameraPitch) - yawZ * sin(uCameraPitch);
  float clipDepth = clamp(((cameraZ - 0.65) / 3.6) * 2.0 - 1.0, -1.0, 1.0);
  gl_Position = vec4(yawX * 1.95 / cameraZ, cameraY * 1.9 / cameraZ + 0.48, clipDepth, 1.0);
  vLevel = height;
  vAge = aGrid.y;
}
