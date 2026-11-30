import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WAVEFORM, MODULATIONS, compareWaveforms, decodeCapture, decodeNativeIqRecording,
  encodeCf32, generateWaveform, signalSpectrum
} from './TxLab';

describe('digital TX lab', () => {
  it.each(MODULATIONS)('generates bounded %s and exactly round trips CF32', modulation => {
    const iq = generateWaveform({ ...DEFAULT_WAVEFORM, modulation });
    const magnitudes = Array.from({ length: iq.length / 2 }, (_, i) => Math.hypot(iq[i * 2], iq[i * 2 + 1]));
    expect(Math.max(...magnitudes)).toBeCloseTo(0.7, 3);
    expect(Math.min(...magnitudes)).toBeGreaterThanOrEqual(0);
    expect(decodeCapture(encodeCf32(iq), 'cf32')).toEqual(iq);
  });

  it('places a positive complex tone at the correct RF offset', () => {
    const settings = { ...DEFAULT_WAVEFORM, modulation: 'Tone' as const, sampleRate: 65536, toneHz: 4096 };
    const { db } = signalSpectrum(generateWaveform(settings), settings.sampleRate);
    expect(db.indexOf(Math.max(...db))).toBe(2304);
    expect(() => generateWaveform({ ...settings, toneHz: settings.sampleRate / 2 })).toThrow(/Nyquist/);
  });

  it('recovers known lag, CFO and gain from a digital transport fixture', () => {
    const settings = DEFAULT_WAVEFORM;
    const reference = generateWaveform(settings);
    const offset = 123;
    const received = new Float32Array(reference.length + offset * 2);
    for (let n = 0; n < settings.samples; n++) {
      const angle = 0.63 + 2 * Math.PI * 3 * n / settings.sampleRate;
      const i = reference[n * 2], q = reference[n * 2 + 1];
      received[(n + offset) * 2] = 0.53 * (i * Math.cos(angle) - q * Math.sin(angle));
      received[(n + offset) * 2 + 1] = 0.53 * (q * Math.cos(angle) + i * Math.sin(angle));
    }
    const result = compareWaveforms(reference, received, settings.sampleRate, 13);
    expect(result.lag).toBe(offset);
    expect(result.correlation).toBeGreaterThan(0.98);
    expect(result.frequencyOffsetHz).toBeCloseTo(3, 4);
    expect(result.phaseDriftDeg).toBeCloseTo(360 * 3 * (settings.samples - 1) / settings.sampleRate, 4);
    expect(result.phaseErrorDeg).toBeLessThan(0.001);
    expect(result.evmPercent).toBeLessThan(0.001);
  });

  it('detects a periodic signal with ambiguous delay', () => {
    const tone = generateWaveform({ ...DEFAULT_WAVEFORM, modulation: 'Tone' });
    const result = compareWaveforms(tone, tone, DEFAULT_WAVEFORM.sampleRate);
    expect(result.correlation).toBeCloseTo(1);
    expect(result.ambiguous).toBe(true);
    expect(result.evmPercent).toBeNull();
  });

  it('reports nonzero residual phase error and EVM after matched alignment', () => {
    const reference = generateWaveform(DEFAULT_WAVEFORM);
    const received = reference.slice();
    for (let n = 0; n < received.length / 2; n++) {
      const phase = n % 2 ? 0.1 : -0.1;
      const i = received[2 * n], q = received[2 * n + 1];
      received[2 * n] = i * Math.cos(phase) - q * Math.sin(phase);
      received[2 * n + 1] = q * Math.cos(phase) + i * Math.sin(phase);
    }
    const result = compareWaveforms(reference, received, DEFAULT_WAVEFORM.sampleRate, 13);
    expect(result.lag).toBe(0);
    expect(result.phaseErrorDeg).toBeCloseTo(0.1 * 180 / Math.PI, 2);
    expect(result.evmPercent).toBeCloseTo(100 * Math.tan(0.1), 2);
  });

  it('takes only a contiguous IQS segment and decodes ESP negative Q', () => {
    const packet = (first: number, count: number, flags: number) => {
      const bytes = new Uint8Array(28 + count * 2);
      const view = new DataView(bytes.buffer);
      view.setUint32(0, 0x31535149, true);
      view.setBigUint64(8, BigInt(first), true);
      view.setUint16(16, count, true);
      bytes[18] = 8; bytes[19] = flags;
      view.setUint16(20, 128, true);
      for (let n = 0; n < count; n++) { bytes[24 + n * 2] = 32; bytes[25 + n * 2] = 224; }
      return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    };
    const decoded = decodeNativeIqRecording(packet(0, 256, 0) + packet(300, 512, 1), 8, 128);
    expect(decoded.length).toBe(1024);
    expect(decoded.slice(0, 2)).toEqual(Float32Array.of(0.25, 0.25));
  });
});
