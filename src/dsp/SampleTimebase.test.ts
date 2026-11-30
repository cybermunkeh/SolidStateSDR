import { describe, expect, it } from 'vitest';
import { deriveWaterfallTimebase, SampleTimebase } from './SampleTimebase';

describe('SampleTimebase', () => {
  it('keeps the visible waterfall clock stable across FFT and sample-rate changes', () => {
    expect(deriveWaterfallTimebase(2_000_000, 16_384)).toEqual({
      hopSamples: 40_000,
      linesPerSecond: 50,
      lineMilliseconds: 20,
      fftWindowMilliseconds: 8.192,
      binWidthHz: 122.0703125,
      windowToHopRatio: 0.4096
    });
    expect(deriveWaterfallTimebase(10_000_000, 32_768).linesPerSecond).toBe(50);
    expect(deriveWaterfallTimebase(31_250, 1_024).linesPerSecond).toBe(50);
  });

  it('derives one stable IQ hop for every requested waterfall line', () => {
    const clock = new SampleTimebase({ sampleRate: 2_000_000, fftSize: 16_384, linesPerSecond: 40 });

    expect(clock.hopSamples).toBe(50_000);
    expect(clock.plan(200_000, 0, 4)).toEqual({
      frames: [{ endSample: 200_000, gapRowsBefore: 0 }],
      droppedLines: 0
    });
    expect(clock.plan(249_999, 0, 4)).toEqual({ frames: [], droppedLines: 0 });
    expect(clock.plan(300_000, 0, 4)).toEqual({
      frames: [
        { endSample: 250_000, gapRowsBefore: 0 },
        { endSample: 300_000, gapRowsBefore: 0 }
      ],
      droppedLines: 0
    });
  });

  it('attaches skipped timeline rows to the first following real FFT frame', () => {
    const clock = new SampleTimebase({ sampleRate: 2_000_000, fftSize: 16_384, linesPerSecond: 40 });

    clock.plan(200_000, 0, 2);
    expect(clock.plan(500_000, 0, 2)).toEqual({
      frames: [
        { endSample: 450_000, gapRowsBefore: 4 },
        { endSample: 500_000, gapRowsBefore: 0 }
      ],
      droppedLines: 4
    });
  });

  it('carries a detected gap forward when no complete FFT can be emitted yet', () => {
    const clock = new SampleTimebase({ sampleRate: 2_000_000, fftSize: 16_384, linesPerSecond: 40 });

    clock.plan(200_000, 0, 2);
    expect(clock.plan(350_000, 340_000, 2)).toEqual({ frames: [], droppedLines: 3 });
    expect(clock.plan(400_000, 340_000, 2)).toEqual({
      frames: [{ endSample: 400_000, gapRowsBefore: 3 }],
      droppedLines: 0
    });
  });

  it('moves to the first complete frame after an IQ transport gap', () => {
    const clock = new SampleTimebase({ sampleRate: 2_000_000, fftSize: 16_384, linesPerSecond: 40 });

    clock.plan(200_000, 0, 2);
    expect(clock.plan(400_000, 360_000, 2)).toEqual({
      frames: [{ endSample: 400_000, gapRowsBefore: 3 }],
      droppedLines: 3
    });
  });

  it('restarts when a new native stream rewinds the absolute sample clock', () => {
    const clock = new SampleTimebase({ sampleRate: 2_000_000, fftSize: 16_384, linesPerSecond: 50 });

    clock.plan(1_000_000, 500_000, 4);
    expect(clock.plan(40_000, 0, 4)).toEqual({
      frames: [{ endSample: 40_000, gapRowsBefore: 0 }],
      droppedLines: 0
    });
  });
});
