import { describe, expect, it } from 'vitest';
import { wheelDeltaPixels, zoomFrequencyRange } from './frequencyZoom';

describe('frequency zoom', () => {
  it('keeps the cursor anchored even after panning', () => {
    const range: [number, number] = [0.2, 0.6];
    const next = zoomFrequencyRange(range, 0.8, -100);
    expect(next[0] + (next[1] - next[0]) * 0.8).toBeCloseTo(0.52, 12);
  });
  it('treats a small touchpad input as a fine change', () => {
    expect(zoomFrequencyRange([0, 1], 0.5, -2)[1]).toBeGreaterThan(0.995);
    expect(wheelDeltaPixels(3, 1, 1000)).toBe(48);
  });
  it('respects both band edges and the zoom limits', () => {
    expect(zoomFrequencyRange([0, 0.1], 1, 240)[0]).toBe(0);
    expect(zoomFrequencyRange([0.9, 1], 0, 240)[1]).toBe(1);
    expect(zoomFrequencyRange([0.25, 0.75], 0.5, 240)).toEqual([0, 1]);
    const tight: [number, number] = [0, 1 / 64];
    expect(zoomFrequencyRange(tight, 1, -240)).toBe(tight);
  });
});
