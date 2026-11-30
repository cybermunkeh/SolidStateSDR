import { FFT } from './fft';
import { createWindow, WindowFunctionType } from './windows';

export interface SpectrumAnalyzerConfig {
  fftSize: number;
  sampleRate: number;
  windowFunction: WindowFunctionType;
  smoothing: number;
  minDb: number;
  maxDb: number;
  gain: number;
  peakHold: boolean;
  dcRemove: boolean;
  frequencyShiftHz?: number;
  peakDecayPerFrame?: number;
}

export interface SpectrumFrame {
  normalized: Float32Array;
  peakNormalized: Float32Array;
  dbfs: Float32Array;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function safeLog10(value: number): number {
  return Math.log10(Math.max(1e-12, value));
}

export class SpectrumAnalyzer {
  private config: SpectrumAnalyzerConfig;

  private fft: FFT;
  private window: Float32Array;

  private fftInput: Float32Array;
  private fftReal: Float32Array;
  private fftImag: Float32Array;
  private iqWindowed: Float32Array;
  private windowCoherentSum: number;

  private normalized: Float32Array;
  private peakNormalized: Float32Array;
  private dbfs: Float32Array;

  constructor(config: SpectrumAnalyzerConfig) {
    this.config = {
      ...config,
      peakDecayPerFrame: config.peakDecayPerFrame ?? 0.003
    };

    this.fft = new FFT(config.fftSize);
    this.window = createWindow(config.fftSize, config.windowFunction);

    this.fftInput = new Float32Array(config.fftSize);
    this.fftReal = new Float32Array(config.fftSize);
    this.fftImag = new Float32Array(config.fftSize);
    this.iqWindowed = new Float32Array(config.fftSize * 2);
    this.windowCoherentSum = this.sumWindow();

    const bins = config.fftSize;
    this.normalized = new Float32Array(bins);
    this.peakNormalized = new Float32Array(bins);
    this.dbfs = new Float32Array(bins);
  }

  updateConfig(next: Partial<SpectrumAnalyzerConfig>): void {
    const old = this.config;
    this.config = {
      ...this.config,
      ...next,
      peakDecayPerFrame: next.peakDecayPerFrame ?? this.config.peakDecayPerFrame
    };

    const fftSizeChanged = old.fftSize !== this.config.fftSize;
    const windowChanged = old.windowFunction !== this.config.windowFunction;

    if (fftSizeChanged) {
      this.fft = new FFT(this.config.fftSize);
      this.fftInput = new Float32Array(this.config.fftSize);
      this.fftReal = new Float32Array(this.config.fftSize);
      this.fftImag = new Float32Array(this.config.fftSize);
      this.iqWindowed = new Float32Array(this.config.fftSize * 2);

      const bins = this.config.fftSize;
      this.normalized = new Float32Array(bins);
      this.peakNormalized = new Float32Array(bins);
      this.dbfs = new Float32Array(bins);
      this.window = createWindow(this.config.fftSize, this.config.windowFunction);
      this.windowCoherentSum = this.sumWindow();
      return;
    }

    if (windowChanged) {
      this.window = createWindow(this.config.fftSize, this.config.windowFunction);
      this.windowCoherentSum = this.sumWindow();
    }
  }

  private sumWindow(): number {
    let sum = 0;
    for (let i = 0; i < this.window.length; i += 1) sum += this.window[i];
    return Math.max(1, sum);
  }

  clearState(): void {
    this.normalized.fill(0);
    this.peakNormalized.fill(0);
    this.dbfs.fill(this.config.minDb);
  }

  analyze(frame: Float32Array): SpectrumFrame {
    const { fftSize, minDb, maxDb } = this.config;
    const range = Math.max(1e-6, maxDb - minDb);
    const smoothing = clamp(this.config.smoothing, 0, 0.999);
    const gain = Math.max(0, this.config.gain);

    const frameStart = Math.max(0, frame.length - fftSize);
    const missing = fftSize - (frame.length - frameStart);

    if (missing > 0) {
      this.fftInput.fill(0, 0, missing);
    }

    for (let i = Math.max(0, missing); i < fftSize; i += 1) {
      const sampleIndex = frameStart + i - missing;
      const sample = frame[sampleIndex] ?? 0;
      this.fftInput[i] = sample * gain * this.window[i];
    }

    this.fft.forwardReal(this.fftInput, this.fftReal, this.fftImag);

    // A real-valued FFT contains only fftSize / 2 + 1 unique bins. The old
    // implementation duplicated each bin to fill fftSize entries, which made
    // renderer geometry ambiguous and wasted half of the waterfall texture.
    const bins = Math.floor(fftSize / 2) + 1;
    const peakDecay = this.config.peakDecayPerFrame ?? 0.003;

    for (let bin = 0; bin < bins; bin += 1) {
      const real = this.fftReal[bin];
      const imag = this.fftImag[bin];
      const isEdgeBin = bin === 0 || bin === fftSize / 2;
      const oneSidedScale = isEdgeBin ? 1 : 2;
      const magnitude = (Math.hypot(real, imag) * oneSidedScale) / this.windowCoherentSum;

      const db = 20 * safeLog10(magnitude);
      const clampedDb = clamp(db, minDb, maxDb);
      const rawNorm = (clampedDb - minDb) / range;

      const smoothed = this.normalized[bin] * smoothing + rawNorm * (1 - smoothing);
      this.normalized[bin] = smoothed;
      this.dbfs[bin] = minDb + smoothed * range;

      if (this.config.peakHold) {
        const decayed = this.peakNormalized[bin] - peakDecay;
        this.peakNormalized[bin] = Math.max(smoothed, decayed);
      } else {
        this.peakNormalized[bin] = smoothed;
      }
    }

    return {
      normalized: this.normalized.subarray(0, bins),
      peakNormalized: this.peakNormalized.subarray(0, bins),
      dbfs: this.dbfs.subarray(0, bins)
    };
  }

  analyzeIq(frame: Float32Array): SpectrumFrame {
    const { fftSize, minDb, maxDb } = this.config;
    if (frame.length !== fftSize * 2) {
      throw new Error(`IQ frame must contain ${fftSize} interleaved complex samples.`);
    }

    let meanI = 0;
    let meanQ = 0;
    if (this.config.dcRemove) {
      for (let i = 0; i < fftSize; i += 1) {
        meanI += frame[i * 2];
        meanQ += frame[i * 2 + 1];
      }
      meanI /= fftSize;
      meanQ /= fftSize;
    }

    for (let i = 0; i < fftSize; i += 1) {
      this.iqWindowed[i * 2] = (frame[i * 2] - meanI) * this.window[i];
      this.iqWindowed[i * 2 + 1] = (frame[i * 2 + 1] - meanQ) * this.window[i];
    }
    this.fft.forwardComplex(this.iqWindowed, this.fftReal, this.fftImag);

    const bins = fftSize;
    const range = Math.max(1e-6, maxDb - minDb);
    const smoothing = clamp(this.config.smoothing, 0, 0.999);
    const peakDecay = this.config.peakDecayPerFrame ?? 0.003;
    const shiftBins = Math.round(((this.config.frequencyShiftHz ?? 0) / Math.max(1, this.config.sampleRate)) * fftSize);

    for (let bin = 0; bin < bins; bin += 1) {
      const fftIndex = ((bin + fftSize / 2 - shiftBins) % fftSize + fftSize) % fftSize;
      const magnitude = Math.hypot(this.fftReal[fftIndex], this.fftImag[fftIndex]) / this.windowCoherentSum;
      const clampedDb = clamp(20 * safeLog10(magnitude), minDb, maxDb);
      const rawNorm = (clampedDb - minDb) / range;
      const smoothed = this.normalized[bin] * smoothing + rawNorm * (1 - smoothing);
      this.normalized[bin] = smoothed;
      this.dbfs[bin] = minDb + smoothed * range;
      this.peakNormalized[bin] = this.config.peakHold
        ? Math.max(smoothed, this.peakNormalized[bin] - peakDecay)
        : smoothed;
    }

    if (this.config.dcRemove && shiftBins !== 0) {
      const hardwareLoBin = fftSize / 2 + shiftBins;
      const binWidthHz = Math.max(1, this.config.sampleRate / fftSize);
      const correctionRadius = Math.max(1, Math.ceil(2_000 / binWidthHz));
      const left = Math.max(0, hardwareLoBin - correctionRadius - 1);
      const right = Math.min(bins - 1, hardwareLoBin + correctionRadius + 1);
      const span = Math.max(1, right - left);
      const leftDb = this.dbfs[left];
      const rightDb = this.dbfs[right];

      // The RSP1 LO residual occupies several bins even after subtracting the
      // exact I/Q mean. Reconstruct only that narrow, offset LO region from
      // its local shoulders; the logical VFO remains 11 kHz away and intact.
      for (let bin = left + 1; bin < right; bin += 1) {
        const mix = (bin - left) / span;
        const correctedDb = leftDb + (rightDb - leftDb) * mix;
        const correctedNormalized = (correctedDb - minDb) / range;
        this.dbfs[bin] = correctedDb;
        this.normalized[bin] = correctedNormalized;
        this.peakNormalized[bin] = correctedNormalized;
      }
    }

    return { normalized: this.normalized, peakNormalized: this.peakNormalized, dbfs: this.dbfs };
  }
}
