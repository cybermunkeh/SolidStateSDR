import { EspSdrControl } from '../types';

export const ESP_DEFAULT: EspSdrControl = {
  port: 'COM6', mhz: 2442, sampleRate: 16000000, bins: 2048, gainIndex: -1,
  bandwidthMhz: 0, offsetKhz: 0, detector: 0, dcMode: 1, dualMode: 1,
  stride: 1, unitsPerFrame: 1, telemetry: true, durationMs: 0, lpfCode: -1,
  mode: 'spectrum', decimation: 128, bits: 8, shift: 7, iqMode: 0
};
export const ESP_ZEPHYR_RATES = [15625, 31250, 62500, 125000, 250000, 500000] as const;
export const ESP_ZEPHYR_DEFAULT: EspSdrControl = {
  ...ESP_DEFAULT, port: 'WINUSB', sampleRate: 125000, mode: 'iq', bandwidthMhz: 0
};
// The shared native wire header represents rates as integer Hz.
export const espDisplayRate = (c: EspSdrControl): number => c.port !== 'WINUSB' && c.mode === 'iq' ? Math.floor(c.sampleRate / (c.decimation ?? 128)) : c.sampleRate;
export const espCenterHz = (c: EspSdrControl): number => c.mhz * 1000000 + (c.offsetKhz ?? 0) * 1000 + (c.mode === 'iq' && c.iqMode === 2 ? c.sampleRate / 4 : 0);
export function normalizeEspSdr(c: EspSdrControl): EspSdrControl {
  if (c.port === 'WINUSB') {
    const sampleRate = ESP_ZEPHYR_RATES.some(rate => rate === c.sampleRate) ? c.sampleRate : 125000;
    return { ...c, sampleRate, mode: 'iq', offsetKhz: 0, iqMode: 0, durationMs: 0, bits: 8 };
  }
  if (c.mode !== 'iq') return { ...c, bins: [256, 512, 1024, 2048].includes(c.bins) ? c.bins : 2048 };
  const budget = c.bits === 16 ? 125000 : 250000;
  let decimation = c.decimation ?? 128;
  while (c.sampleRate / decimation > budget && decimation < 1024) decimation *= 2;
  const maximumFft = c.durationMs === 0 ? Infinity : c.sampleRate / decimation * (c.durationMs ?? 500) / 1000;
  let bins = Math.max(1024, c.bins);
  while (bins > maximumFft && bins > 1024) bins /= 2;
  return { ...c, decimation, bins };
}
