import { describe, expect, it } from 'vitest';
import { deriveWaterfallGeometry } from './WaterfallGeometry';

describe('deriveWaterfallGeometry', () => {
  it('keeps FFT resolution, history duration, and GPU bytes consistent', () => {
    expect(deriveWaterfallGeometry(16_384, 40)).toEqual({
      bins: 16_384,
      rows: 800,
      historySeconds: 20,
      textureBytes: 13_107_200
    });
  });

  it('keeps the largest supported FFT and line rate within 32 MiB', () => {
    const geometry = deriveWaterfallGeometry(32_768, 50);

    expect(geometry.rows).toBe(1_000);
    expect(geometry.historySeconds).toBe(20);
    expect(geometry.textureBytes).toBeLessThanOrEqual(32 * 1024 * 1024);
  });
});

it('uses displayed bin count rather than transform size for real-input spectra', () => {
  const geometry = deriveWaterfallGeometry(8_193, 50);

  expect(geometry.bins).toBe(8_193);
  expect(geometry.rows).toBe(1_000);
  expect(geometry.textureBytes).toBe(8_193_000);
});
