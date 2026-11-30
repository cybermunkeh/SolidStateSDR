import { describe, expect, it } from 'vitest';
import { ESP_DEFAULT, espCenterHz, espDisplayRate, normalizeEspSdr } from './EspSdrCapabilities';

describe('ESP legal control combinations', () => {
  it('keeps on-device FFT within firmware capabilities', () => {
    expect(normalizeEspSdr({ ...ESP_DEFAULT, bins: 32768 }).bins).toBe(2048);
  });
  it('fits 16-bit IQ into the measured USB budget', () => {
    const c = normalizeEspSdr({ ...ESP_DEFAULT, mode: 'iq', sampleRate: 80000000, decimation: 64, bits: 16 });
    expect(c.decimation).toBe(1024);
    expect(espDisplayRate(c)).toBe(78125);
  });
  it('never selects an FFT longer than a bounded capture', () => {
    const c = normalizeEspSdr({ ...ESP_DEFAULT, mode: 'iq', decimation: 1024, durationMs: 100, bins: 32768 });
    expect(c.bins).toBe(1024);
  });
  it('maps fine tuning and fs/4 selection into the displayed RF coordinates', () => {
    expect(espCenterHz({ ...ESP_DEFAULT, mode: 'iq', offsetKhz: -125, iqMode: 2 })).toBe(2445875000);
  });
  it('uses the native integer wire rate for fractional decimation rates', () => {
    expect(espDisplayRate({ ...ESP_DEFAULT, mode: 'iq', sampleRate: 40000000, decimation: 1024 })).toBe(39062);
  });
  it('uses the exact Zephyr USB sample rate without legacy ADC decimation or LO correction', () => {
    const c = normalizeEspSdr({ ...ESP_DEFAULT, port: 'WINUSB', sampleRate: 250000, iqMode: 2, offsetKhz: 125 });
    expect(c.mode).toBe('iq');
    expect(espDisplayRate(c)).toBe(250000);
    expect(espCenterHz(c)).toBe(2442000000);
  });
});
