import { describe, expect, it } from 'vitest';
import { SpectrumAnalyzer } from './SpectrumAnalyzer';

function constantIqFrame(size: number): Float32Array {
  const frame = new Float32Array(size * 2);
  for (let sample = 0; sample < size; sample += 1) {
    frame[sample * 2] = 0.5;
    frame[sample * 2 + 1] = -0.25;
  }
  return frame;
}

function iqTone(size: number, binOffset: number): Float32Array {
  const frame = new Float32Array(size * 2);
  for (let sample = 0; sample < size; sample += 1) {
    const phase = (2 * Math.PI * binOffset * sample) / size;
    frame[sample * 2] = 0.5 * Math.cos(phase);
    frame[sample * 2 + 1] = 0.5 * Math.sin(phase);
  }
  return frame;
}

function iqTones(size: number, binOffsets: number[]): Float32Array {
  const frame = new Float32Array(size * 2);
  for (let sample = 0; sample < size; sample += 1) {
    for (const binOffset of binOffsets) {
      const phase = (2 * Math.PI * binOffset * sample) / size;
      frame[sample * 2] += 0.25 * Math.cos(phase);
      frame[sample * 2 + 1] += 0.25 * Math.sin(phase);
    }
  }
  return frame;
}

function analyzer(dcRemove: boolean, frequencyShiftHz = 0): SpectrumAnalyzer {
  return new SpectrumAnalyzer({
    fftSize: 1024,
    sampleRate: 2_000_000,
    windowFunction: 'rectangular',
    smoothing: 0,
    minDb: -140,
    maxDb: 0,
    gain: 1,
    peakHold: false,
    dcRemove,
    frequencyShiftHz
  });
}

describe('SpectrumAnalyzer DC removal', () => {
  it('removes a constant I/Q component from the center FFT bin', () => {
    const frame = constantIqFrame(1024);

    expect(analyzer(true).analyzeIq(frame).dbfs[512]).toBeLessThan(-130);
    expect(analyzer(false).analyzeIq(frame).dbfs[512]).toBeGreaterThan(-10);
  });

  it('does not hide nearby spectrum while removing the exact DC component', () => {
    const nearbySignal = analyzer(true).analyzeIq(iqTone(1024, 32));

    expect(nearbySignal.dbfs[544]).toBeGreaterThan(-10);
  });

  it('does not create correction shoulders around the center', () => {
    const spectrum = analyzer(true).analyzeIq(iqTones(1024, [-10, 10]));

    expect(spectrum.dbfs[512]).toBeLessThan(-130);
    expect(spectrum.dbfs[502]).toBeGreaterThan(-16);
    expect(spectrum.dbfs[522]).toBeGreaterThan(-16);
  });

  it('preserves the tuned signal at display center while removing an offset hardware LO', () => {
    const size = 1024;
    const frame = iqTone(size, -26);
    for (let sample = 0; sample < size; sample += 1) {
      frame[sample * 2] += 0.2;
      frame[sample * 2 + 1] -= 0.1;
    }

    const spectrum = analyzer(true, 26 * 2_000_000 / size).analyzeIq(frame);

    expect(spectrum.dbfs[512]).toBeGreaterThan(-10);
    expect(spectrum.dbfs[538]).toBeLessThan(-130);
  });

  it('removes residual LO energy in adjacent bins without touching the tuned center', () => {
    const size = 1024;
    const shiftBins = 6;
    const spectrum = analyzer(true, shiftBins * 2_000_000 / size)
      .analyzeIq(iqTones(size, [-shiftBins, 1]));

    expect(spectrum.dbfs[512]).toBeGreaterThan(-16);
    expect(spectrum.dbfs[512 + shiftBins + 1]).toBeLessThan(-60);
  });
});

describe('SpectrumAnalyzer real-input geometry', () => {
  it('returns only the unique one-sided FFT bins', () => {
    const size = 1024;
    const frame = new Float32Array(size);
    for (let sample = 0; sample < size; sample += 1) {
      frame[sample] = 0.5 * Math.sin((2 * Math.PI * 64 * sample) / size);
    }

    const spectrum = analyzer(false).analyze(frame);

    expect(spectrum.normalized.length).toBe(size / 2 + 1);
    expect(spectrum.peakNormalized.length).toBe(size / 2 + 1);
    expect(spectrum.dbfs.length).toBe(size / 2 + 1);
    expect(spectrum.dbfs[64]).toBeGreaterThan(-10);
  });
});
