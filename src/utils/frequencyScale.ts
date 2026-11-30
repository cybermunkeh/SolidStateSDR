import { FrequencyScale } from '../types';

export function frequencyToXNorm(freqHz: number, nyquistHz: number, scale: FrequencyScale): number {
  if (nyquistHz <= 0) {
    return 0;
  }

  if (scale === 'linear') {
    return Math.min(1, Math.max(0, freqHz / nyquistHz));
  }

  const minHz = 20;
  const clamped = Math.min(Math.max(freqHz, minHz), nyquistHz);
  const logRange = Math.log(nyquistHz / minHz);
  if (logRange <= 0) {
    return 0;
  }

  return Math.min(1, Math.max(0, Math.log(clamped / minHz) / logRange));
}

export function xNormToFrequency(xNorm: number, nyquistHz: number, scale: FrequencyScale): number {
  const clamped = Math.min(1, Math.max(0, xNorm));
  if (scale === 'linear') {
    return clamped * nyquistHz;
  }

  const minHz = 20;
  if (nyquistHz <= minHz) {
    return nyquistHz;
  }

  return minHz * Math.pow(nyquistHz / minHz, clamped);
}

export function frequencyToBinIndex(freqHz: number, sampleRate: number, bins: number): number {
  if (sampleRate <= 0 || bins <= 0) {
    return 0;
  }

  const nyquist = sampleRate * 0.5;
  const normalized = Math.min(1, Math.max(0, freqHz / nyquist));
  return Math.min(bins - 1, Math.max(0, Math.round(normalized * (bins - 1))));
}

export function formatFrequency(freqHz: number | null): string {
  if (freqHz === null || !Number.isFinite(freqHz)) {
    return '-';
  }

  if (freqHz >= 1000) {
    return `${(freqHz / 1000).toFixed(2)} kHz`;
  }

  return `${freqHz.toFixed(1)} Hz`;
}

export function formatDb(db: number | null): string {
  if (db === null || !Number.isFinite(db)) {
    return '-';
  }
  return `${db.toFixed(1)} dBFS`;
}
