import { FFT } from './fft';

export const MODULATIONS = ['Tone', 'Dual-Tone', 'AM', 'FM', 'ASK', 'FSK', 'BPSK', 'QPSK'] as const;
export type Modulation = typeof MODULATIONS[number];
export interface WaveformSettings {
  modulation: Modulation;
  sampleRate: number;
  samples: number;
  toneHz: number;
  symbolRate: number;
  amplitude: number;
  deviationHz: number;
}
export const MAX_IQ_SAMPLES = 65536;
export const DEFAULT_WAVEFORM: WaveformSettings = {
  modulation: 'QPSK', sampleRate: 125000, samples: 4096,
  toneHz: 1500, symbolRate: 10000, amplitude: 0.7, deviationHz: 4000
};
const tau = 2 * Math.PI;
export const isKeyed = (mode: Modulation): boolean => ['ASK', 'FSK', 'BPSK', 'QPSK'].includes(mode);

export function generateWaveform(config: WaveformSettings): Float32Array {
  const { modulation, samples, sampleRate, symbolRate, toneHz, amplitude, deviationHz } = config;
  if (![samples, sampleRate, symbolRate, toneHz, amplitude, deviationHz].every(Number.isFinite)
      || !Number.isInteger(samples) || samples < 256 || samples > MAX_IQ_SAMPLES
      || sampleRate < 1000 || sampleRate > 80000000 || amplitude <= 0 || amplitude > 1
      || toneHz < 0 || deviationHz < 0 || symbolRate <= 0
      || (isKeyed(modulation) && symbolRate > sampleRate / 2)) throw new Error('Invalid waveform settings.');
  const maxFrequency = modulation === 'Dual-Tone' ? 2 * toneHz
    : modulation === 'FM' ? toneHz + deviationHz
      : modulation === 'FSK' ? deviationHz : toneHz;
  if (maxFrequency >= sampleRate / 2) throw new Error('Frequency must stay below Nyquist.');

  const iq = new Float32Array(samples * 2);
  // Deterministic xorshift sequence makes an exported fixture repeatable.
  let random = 0x93ac162d, symbolIndex = -1, symbol = 0, phase = 0;
  for (let n = 0; n < samples; n++) {
    const nextSymbol = Math.floor(n * symbolRate / sampleRate);
    if (isKeyed(modulation) && nextSymbol !== symbolIndex) {
      symbolIndex = nextSymbol;
      random ^= random << 13; random ^= random >>> 17; random ^= random << 5;
      symbol = random & 3;
    }
    const t = n / sampleRate;
    const angle = tau * toneHz * t;
    let i = 0, q = 0;
    switch (modulation) {
      case 'Tone': i = Math.cos(angle); q = Math.sin(angle); break;
      case 'Dual-Tone':
        i = (Math.cos(angle) + Math.cos(2 * angle)) / 2;
        q = (Math.sin(angle) + Math.sin(2 * angle)) / 2;
        break;
      case 'AM': i = 0.625 + 0.375 * Math.cos(angle); break;
      case 'FM':
      case 'FSK': {
        i = Math.cos(phase); q = Math.sin(phase);
        const f = modulation === 'FM' ? deviationHz * Math.cos(angle) : deviationHz * (symbol & 1 ? 1 : -1);
        phase = (phase + tau * f / sampleRate) % tau;
        break;
      }
      case 'ASK': i = symbol & 1 ? 1 : 0; break;
      case 'BPSK': i = symbol & 1 ? 1 : -1; break;
      case 'QPSK': i = (symbol & 1 ? 1 : -1) * Math.SQRT1_2; q = (symbol & 2 ? 1 : -1) * Math.SQRT1_2; break;
    }
    iq[2 * n] = amplitude * i;
    iq[2 * n + 1] = amplitude * q;
  }
  return iq;
}

export function signalSpectrum(iq: Float32Array, sampleRate: number) {
  const size = 2 ** Math.floor(Math.log2(Math.min(4096, iq.length / 2)));
  const input = new Float32Array(size * 2);
  const re = new Float32Array(size), im = new Float32Array(size);
  let coherentSum = 0;
  for (let n = 0; n < size; n++) {
    const window = 0.5 - 0.5 * Math.cos(tau * n / (size - 1));
    input[2 * n] = iq[2 * n] * window;
    input[2 * n + 1] = iq[2 * n + 1] * window;
    coherentSum += window;
  }
  new FFT(size).forwardComplex(input, re, im);
  const power = new Float32Array(size);
  let total = 0;
  for (let n = 0; n < size; n++) {
    const k = (n + size / 2) % size;
    power[n] = (re[k] ** 2 + im[k] ** 2) / coherentSum ** 2;
    total += power[n];
  }
  let sum = 0, low = 0, high = size - 1;
  for (let n = 0; n < size; n++) {
    sum += power[n];
    if (sum < total * 0.005) low = n + 1;
    if (sum >= total * 0.995) { high = n; break; }
  }
  return {
    db: power.map(value => 10 * Math.log10(Math.max(1e-12, value))),
    occupiedHz: total > 0 ? (high - low + 1) * sampleRate / size : null
  };
}

export function encodeCf32(iq: Float32Array): ArrayBuffer {
  const bytes = new ArrayBuffer(iq.length * 4), view = new DataView(bytes);
  for (let i = 0; i < iq.length; i++) view.setFloat32(i * 4, iq[i], true);
  return bytes;
}

export function decodeCapture(bytes: ArrayBuffer, format: 'cf32' | 'cs8' | 'esp-cap16'): Float32Array {
  const view = new DataView(bytes);
  const stride = format === 'cf32' ? 8 : 2;
  const samples = bytes.byteLength / stride;
  if (!Number.isInteger(samples) || samples < 256 || samples > MAX_IQ_SAMPLES)
    throw new Error('Capture must contain 256–65536 complete complex samples.');
  const iq = new Float32Array(samples * 2);
  for (let n = 0; n < iq.length; n++) {
    const value = format === 'cf32' ? view.getFloat32(4 * n, true) : view.getInt8(n) / 128;
    if (!Number.isFinite(value) || Math.abs(value) > 2) throw new Error('Capture contains invalid normalized samples.');
    iq[n] = format === 'esp-cap16' && n % 2 === 1 ? -value : value;
  }
  return iq;
}

// IQREC payloads have been CRC checked by the native serial helper. Separate
// contiguous runs instead of inventing samples across an acquisition gap.
export function decodeNativeIqRecording(hex: string, bits: number, decimation: number): Float32Array {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex) || hex.length > 8 * 1024 * 1024) throw new Error('Invalid IQ recording.');
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const view = new DataView(bytes.buffer);
  let bestStart = 0, bestEnd = 0, bestSamples = 0;
  let start = 0, samples = 0, expected: bigint | null = null;
  for (let pos = 0; pos < bytes.length;) {
    if (pos + 28 > bytes.length || view.getUint32(pos, true) !== 0x31535149) throw new Error('Invalid IQS frame header.');
    const count = view.getUint16(pos + 16, true);
    const payload = Math.ceil(count * bits / 4);
    const end = pos + 28 + payload;
    if (end > bytes.length || !count || payload > 1024 || bytes[pos + 18] !== bits || view.getUint16(pos + 20, true) !== decimation)
      throw new Error('Invalid IQS frame shape.');
    const first = view.getBigUint64(pos + 8, true);
    if (first !== expected || (bytes[pos + 19] & 3)) { start = pos; samples = 0; }
    samples += count;
    expected = first + BigInt(count);
    if (samples > bestSamples) { bestSamples = samples; bestStart = start; bestEnd = end; }
    pos = end;
  }
  if (bestSamples < 256) throw new Error('No contiguous run of at least 256 I/Q samples.');
  const iq = new Float32Array(2 * Math.min(bestSamples, MAX_IQ_SAMPLES));
  const decodeNibble = (n: number) => (n >= 8 ? n - 16 : n) / 8;
  let out = 0;
  for (let pos = bestStart; pos < bestEnd && out < iq.length;) {
    const count = view.getUint16(pos + 16, true);
    const limit = Math.min(count, (iq.length - out) / 2);
    for (let n = 0; n < limit; n++) {
      const index = pos + 24 + n * bits / 4;
      if (bits === 16) {
        iq[out++] = view.getInt16(index, true) / 32768;
        iq[out++] = -view.getInt16(index + 2, true) / 32768;
      } else if (bits === 8) {
        iq[out++] = view.getInt8(index) / 128;
        iq[out++] = -view.getInt8(index + 1) / 128;
      } else {
        iq[out++] = decodeNibble(bytes[index] & 15);
        iq[out++] = -decodeNibble(bytes[index] >> 4);
      }
    }
    pos += 28 + Math.ceil(count * bits / 4);
  }
  return iq;
}

export interface Comparison {
  lag: number;
  correlation: number;
  ambiguous: boolean;
  overlap: number;
  frequencyOffsetHz: number | null;
  phaseDriftDeg: number | null;
  phaseErrorDeg: number | null;
  evmPercent: number | null;
}

export function compareWaveforms(ref: Float32Array, rx: Float32Array, sampleRate: number, excludePeakRadius = 4): Comparison {
  const a = ref.length / 2, b = rx.length / 2;
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 256 || b < 256 || a > MAX_IQ_SAMPLES || b > MAX_IQ_SAMPLES
      || !Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error('Invalid comparison inputs.');
  const n = 2 ** Math.ceil(Math.log2(a + b - 1));
  const fft = new FFT(n);
  const input = new Float32Array(2 * n), ar = new Float32Array(n), ai = new Float32Array(n);
  const br = new Float32Array(n), bi = new Float32Array(n);
  input.set(ref); fft.forwardComplex(input, ar, ai);
  input.fill(0); input.set(rx); fft.forwardComplex(input, br, bi);
  // IFFT of RX * conjugate(ref), obtained as conjugate(FFT(conjugate(...)))/N.
  for (let k = 0; k < n; k++) {
    input[k * 2] = br[k] * ar[k] + bi[k] * ai[k];
    input[k * 2 + 1] = br[k] * ai[k] - bi[k] * ar[k];
  }
  fft.forwardComplex(input, br, bi);
  const energy = (values: Float32Array) => {
    const sums = new Float64Array(values.length / 2 + 1);
    for (let k = 0; k < sums.length - 1; k++) sums[k + 1] = sums[k] + values[k * 2] ** 2 + values[k * 2 + 1] ** 2;
    return sums;
  };
  const ae = energy(ref), be = energy(rx);
  const minOverlap = Math.max(256, Math.ceil(Math.min(a, b) * 0.75));
  const scores = new Float32Array(a + b - 1);
  let best = 0, lag = 0;
  for (let offset = minOverlap - a; offset <= b - minOverlap; offset++) {
    const start = Math.max(0, -offset), end = Math.min(a, b - offset);
    const norm = Math.sqrt((ae[end] - ae[start]) * (be[end + offset] - be[start + offset]));
    if (norm <= 1e-12) continue;
    const index = (offset + n) % n;
    const score = Math.min(1, Math.hypot(br[index], bi[index]) / (n * norm));
    scores[offset + a - 1] = score;
    if (score > best || (score === best && Math.abs(offset) < Math.abs(lag))) { best = score; lag = offset; }
  }
  const ambiguous = scores.some((score, index) => Math.abs(index - (a - 1) - lag) > excludePeakRadius && score >= best * 0.98);
  const start = Math.max(0, -lag), end = Math.min(a, b - lag);
  const result: Comparison = { lag, correlation: best, ambiguous, overlap: end - start,
    frequencyOffsetHz: null, phaseDriftDeg: null, phaseErrorDeg: null, evmPercent: null };
  if (best < 0.35 || ambiguous) return result;

  // Fit phase(RX * conjugate(ref)) over the overlap. Zero / near-zero
  // samples have undefined phase and are excluded from the fit.
  let count = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, previous = 0, unwrapped = 0;
  for (let j = start; j < end; j++) {
    const i = ref[2 * j], q = ref[2 * j + 1];
    const x = rx[2 * (j + lag)], y = rx[2 * (j + lag) + 1];
    if ((i * i + q * q) * (x * x + y * y) < 1e-12) continue;
    const phase = Math.atan2(y * i - x * q, x * i + y * q);
    const delta = phase - previous;
    unwrapped = count ? unwrapped + Math.atan2(Math.sin(delta), Math.cos(delta)) : phase;
    previous = phase;
    const t = j - start;
    count++; sx += t; sy += unwrapped; sxx += t * t; sxy += t * unwrapped;
  }
  const denominator = count * sxx - sx * sx;
  if (count < 64 || denominator <= 0) return result;
  const slope = (count * sxy - sx * sy) / denominator;
  const intercept = (sy - slope * sx) / count;
  let correctedReal = 0, phasePower = 0, phaseCount = 0;
  const refEnergy = ae[end] - ae[start], rxEnergy = be[end + lag] - be[start + lag];
  for (let j = start; j < end; j++) {
    const i = ref[2 * j], q = ref[2 * j + 1];
    const x = rx[2 * (j + lag)], y = rx[2 * (j + lag) + 1];
    const re = x * i + y * q, im = y * i - x * q;
    const phase = intercept + slope * (j - start);
    const correctedRe = re * Math.cos(phase) + im * Math.sin(phase);
    const correctedIm = im * Math.cos(phase) - re * Math.sin(phase);
    correctedReal += correctedRe;
    if (re * re + im * im >= 1e-12) { phasePower += Math.atan2(correctedIm, correctedRe) ** 2; phaseCount++; }
  }
  const gain = correctedReal / refEnergy;
  if (gain <= 0) return result;
  return { ...result, frequencyOffsetHz: slope * sampleRate / tau,
    phaseDriftDeg: slope * (end - start - 1) * 180 / Math.PI,
    phaseErrorDeg: Math.sqrt(phasePower / phaseCount) * 180 / Math.PI,
    evmPercent: 100 * Math.sqrt(Math.max(0, rxEnergy / (refEnergy * gain * gain) - 1))
  };
}
