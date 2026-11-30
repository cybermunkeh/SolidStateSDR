import { FrequencyScale } from '../../types';
import {
  RenderFrameOptions,
  SpectrogramRenderer,
  WaterfallRowMetadata,
  WaterfallTimelineStatus
} from './types';

const FALLBACK_ROWS = 1024;
const MAX_FALLBACK_WATERFALL_BYTES = 16 * 1024 * 1024;

function rowsForBins(bins: number): number {
  return Math.max(128, Math.min(FALLBACK_ROWS, Math.floor(MAX_FALLBACK_WATERFALL_BYTES / bins)));
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function remapWaterfallLevel(level: number, options: RenderFrameOptions): number {
  const blackPoint = Math.min(0.98, clamp01(options.waterfallBlackPoint));
  const whitePoint = Math.max(blackPoint + 0.001, clamp01(options.waterfallWhitePoint));
  const linear = clamp01((level - blackPoint) / (whitePoint - blackPoint));
  const smooth = linear * linear * (3 - 2 * linear);
  return Math.pow(smooth, Math.max(0.05, options.waterfallGamma));
}

function mapXNormToFreqNorm(xNorm: number, scale: FrequencyScale, sampleRate: number): number {
  if (scale === 'linear') {
    return clamp01(xNorm);
  }

  const nyquist = Math.max(1, sampleRate * 0.5);
  const minHz = 20;
  if (nyquist <= minHz) {
    return 1;
  }

  const freq = minHz * Math.pow(nyquist / minHz, clamp01(xNorm));
  return clamp01(freq / nyquist);
}

function sampleReducedBins(
  values: Uint8Array,
  startBin: number,
  endBin: number,
  peakWeight: number
): number {
  const first = Math.max(0, Math.min(values.length - 1, Math.floor(startBin)));
  const last = Math.max(first, Math.min(values.length - 1, Math.ceil(endBin)));
  let total = 0;
  let maximum = 0;
  let count = 0;

  for (let bin = first; bin <= last; bin += 1) {
    const value = values[bin] / 255;
    total += value;
    maximum = Math.max(maximum, value);
    count += 1;
  }

  const average = count > 0 ? total / count : 0;
  return average * (1 - peakWeight) + maximum * peakWeight;
}

export class Canvas2DFallbackRenderer implements SpectrogramRenderer {
  readonly isWebGL = false;

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  private fftSize = 1024;
  private bins = 1024;
  private rows = rowsForBins(this.bins);
  private writeRow = 0;
  private validWaterfallRows = 0;
  private gapWaterfallRows = 0;
  private linesPerSecond = 50;
  private newestEndSample: number | null = null;
  private newestSampleRate: number | null = null;

  private ring = new Uint8Array(this.bins * this.rows);
  private gapRing = new Uint8Array(this.rows);
  private spectrum = new Uint8Array(this.bins);
  private peaks = new Uint8Array(this.bins);

  private palette = new Uint8Array(256 * 3);

  private waterfallCanvas: HTMLCanvasElement;
  private waterfallCtx: CanvasRenderingContext2D;
  private waterfallImage: ImageData;

  constructor(canvas: HTMLCanvasElement, initialPalette: Uint8Array) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to get 2D context for fallback renderer.');
    }

    this.ctx = ctx;

    this.waterfallCanvas = document.createElement('canvas');
    this.waterfallCanvas.width = this.bins;
    this.waterfallCanvas.height = this.rows;

    const wfCtx = this.waterfallCanvas.getContext('2d');
    if (!wfCtx) {
      throw new Error('Failed to create waterfall fallback context.');
    }

    this.waterfallCtx = wfCtx;
    this.waterfallImage = this.waterfallCtx.createImageData(this.bins, this.rows);

    this.setPalette(initialPalette);
    this.clearWaterfall();
  }

  setGeometry(fftSize: number, binCount: number): void {
    const nextFftSize = Math.max(2, Math.floor(fftSize));
    const nextBinCount = Math.max(16, Math.floor(binCount));
    if (nextFftSize === this.fftSize && nextBinCount === this.bins) return;

    this.fftSize = nextFftSize;
    this.bins = nextBinCount;
    this.rows = rowsForBins(this.bins);
    this.ring = new Uint8Array(this.bins * this.rows);
    this.gapRing = new Uint8Array(this.rows);
    this.spectrum = new Uint8Array(this.bins);
    this.peaks = new Uint8Array(this.bins);

    this.waterfallCanvas.width = this.bins;
    this.waterfallCanvas.height = this.rows;
    this.waterfallImage = this.waterfallCtx.createImageData(this.bins, this.rows);
    this.writeRow = 0;
    this.validWaterfallRows = 0;
  }

  setWaterfallLineRate(linesPerSecond: number): void {
    this.linesPerSecond = Number.isFinite(linesPerSecond) ? Math.max(1, linesPerSecond) : 50;
    this.clearWaterfall();
  }

  setPalette(palette: Uint8Array): void {
    this.palette = new Uint8Array(palette);
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    const width = Math.max(1, Math.round(cssWidth * dpr));
    const height = Math.max(1, Math.round(cssHeight * dpr));

    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  updateSpectrum(normalized: Float32Array, peak: Float32Array | null): void {
    for (let i = 0; i < this.bins; i += 1) {
      const level = Math.round(clamp01(normalized[i] ?? 0) * 255);
      this.spectrum[i] = level;

      if (peak) {
        this.peaks[i] = Math.round(clamp01(peak[i] ?? 0) * 255);
      }
    }
  }

  updateSpectrumBytes(normalized: Uint8Array, peak: Uint8Array | null): void {
    if (normalized.length < this.bins) return;
    this.spectrum.set(normalized.subarray(0, this.bins));
    if (peak && peak.length >= this.bins) this.peaks.set(peak.subarray(0, this.bins));
    else this.peaks.fill(0);
  }

  appendWaterfallRow(normalized: Float32Array, metadata?: WaterfallRowMetadata): void {
    const offset = this.writeRow * this.bins;
    for (let i = 0; i < this.bins; i += 1) {
      this.ring[offset + i] = Math.round(clamp01(normalized[i] ?? 0) * 255);
    }
    this.setGapFlag(this.writeRow, false);
    this.newestEndSample = metadata?.endSample ?? this.newestEndSample;
    this.newestSampleRate = metadata?.sampleRate ?? this.newestSampleRate;
    this.advanceWriteRow();
  }

  appendWaterfallRowBytes(normalized: Uint8Array, metadata?: WaterfallRowMetadata): void {
    if (normalized.length < this.bins) return;
    const offset = this.writeRow * this.bins;
    this.ring.set(normalized.subarray(0, this.bins), offset);
    this.setGapFlag(this.writeRow, false);
    this.newestEndSample = metadata?.endSample ?? this.newestEndSample;
    this.newestSampleRate = metadata?.sampleRate ?? this.newestSampleRate;
    this.advanceWriteRow();
  }

  advanceWaterfallRows(rows: number): void {
    const count = Math.max(0, Math.floor(rows));
    if (count === 0) return;

    if (count >= this.rows) {
      this.ring.fill(0);
      this.gapRing.fill(1);
      this.writeRow = count % this.rows;
      this.validWaterfallRows = this.rows;
      this.gapWaterfallRows = this.rows;
      return;
    }

    for (let row = 0; row < count; row += 1) {
      const offset = this.writeRow * this.bins;
      const previousRow = (this.writeRow - 1 + this.rows) % this.rows;
      const previousOffset = previousRow * this.bins;
      this.ring.copyWithin(offset, previousOffset, previousOffset + this.bins);
      this.setGapFlag(this.writeRow, true);
      this.advanceWriteRow();
    }
  }

  getWaterfallTimelineStatus(): WaterfallTimelineStatus {
    return {
      linesPerSecond: this.linesPerSecond,
      historyRows: this.rows,
      validRows: this.validWaterfallRows,
      gapRows: this.gapWaterfallRows,
      newestEndSample: this.newestEndSample,
      newestTimeSeconds: this.newestEndSample !== null && this.newestSampleRate !== null
        ? this.newestEndSample / this.newestSampleRate
        : null
    };
  }

  private setGapFlag(row: number, isGap: boolean): void {
    const previous = this.gapRing[row] !== 0;
    if (previous !== isGap) this.gapWaterfallRows += isGap ? 1 : -1;
    this.gapRing[row] = isGap ? 1 : 0;
  }

  private advanceWriteRow(): void {
    this.writeRow = (this.writeRow + 1) % this.rows;
    this.validWaterfallRows = Math.min(this.rows, this.validWaterfallRows + 1);
  }

  clearWaterfall(): void {
    this.ring.fill(0);
    this.gapRing.fill(0);
    this.writeRow = 0;
    this.validWaterfallRows = 0;
    this.gapWaterfallRows = 0;
    this.newestEndSample = null;
    this.newestSampleRate = null;
  }

  render(options: RenderFrameOptions): void {
    const width = this.canvas.width;
    const height = this.canvas.height;

    this.ctx.fillStyle = '#000000';
    this.ctx.fillRect(0, 0, width, height);

    if (options.viewMode === 'spectrum') {
      this.drawSpectrum(0, 0, width, height, options);
      return;
    }

    if (options.viewMode === 'waterfall') {
      this.drawWaterfall(0, 0, width, height, options);
      return;
    }

    const spectrumHeight = Math.max(1, Math.floor(height * options.spectrumSplitRatio));
    const waterfallHeight = Math.max(1, height - spectrumHeight);

    this.drawSpectrum(0, 0, width, spectrumHeight, options);
    this.drawWaterfall(0, spectrumHeight, width, waterfallHeight, options);
  }

  private drawSpectrum(
    x: number,
    y: number,
    width: number,
    height: number,
    options: RenderFrameOptions
  ): void {
    this.ctx.save();
    this.ctx.translate(x, y);

    this.ctx.strokeStyle = '#b7d4ff';
    this.ctx.lineWidth = 1.2;
    this.ctx.beginPath();

    for (let px = 0; px < width; px += 1) {
      const leftX = Math.max(0, (px - 0.5) / Math.max(1, width - 1));
      const rightX = Math.min(1, (px + 0.5) / Math.max(1, width - 1));
      const leftMapped = mapXNormToFreqNorm(leftX, options.frequencyScale, options.sampleRate);
      const rightMapped = mapXNormToFreqNorm(rightX, options.frequencyScale, options.sampleRate);
      const startNorm = options.zoomStart + leftMapped * (options.zoomEnd - options.zoomStart);
      const endNorm = options.zoomStart + rightMapped * (options.zoomEnd - options.zoomStart);
      const amplitude = sampleReducedBins(
        this.spectrum,
        startNorm * (this.bins - 1),
        endNorm * (this.bins - 1),
        0.68
      );
      const py = height - amplitude * height;

      if (px === 0) {
        this.ctx.moveTo(0, py);
      } else {
        this.ctx.lineTo(px, py);
      }
    }

    this.ctx.stroke();

    if (options.showPeaks) {
      this.ctx.strokeStyle = '#fff0b8';
      this.ctx.lineWidth = 1;
      this.ctx.beginPath();

      for (let px = 0; px < width; px += 1) {
        const leftX = Math.max(0, (px - 0.5) / Math.max(1, width - 1));
        const rightX = Math.min(1, (px + 0.5) / Math.max(1, width - 1));
        const leftMapped = mapXNormToFreqNorm(leftX, options.frequencyScale, options.sampleRate);
        const rightMapped = mapXNormToFreqNorm(rightX, options.frequencyScale, options.sampleRate);
        const startNorm = options.zoomStart + leftMapped * (options.zoomEnd - options.zoomStart);
        const endNorm = options.zoomStart + rightMapped * (options.zoomEnd - options.zoomStart);
        const amplitude = sampleReducedBins(
          this.peaks,
          startNorm * (this.bins - 1),
          endNorm * (this.bins - 1),
          1
        );
        const py = height - amplitude * height;

        if (px === 0) {
          this.ctx.moveTo(0, py);
        } else {
          this.ctx.lineTo(px, py);
        }
      }

      this.ctx.stroke();
    }

    this.ctx.restore();
  }

  private drawWaterfall(
    x: number,
    y: number,
    width: number,
    height: number,
    options: RenderFrameOptions
  ): void {
    const pixels = this.waterfallImage.data;
    const persistence = clamp01(options.persistence);

    for (let displayRow = 0; displayRow < this.rows; displayRow += 1) {
      const hasData = displayRow < this.validWaterfallRows;
      const sourceRow = (this.writeRow - 1 - displayRow + this.rows * 2) % this.rows;
      const srcOffset = sourceRow * this.bins;
      const fade = Math.exp(-(displayRow / this.rows) * (8 - 7.35 * persistence));

      for (let bin = 0; bin < this.bins; bin += 1) {
        const px = (displayRow * this.bins + bin) * 4;
        const raw = hasData ? this.ring[srcOffset + bin] / 255 : 0;
        const intensity = remapWaterfallLevel(raw, options) * fade;
        const idx = Math.min(255, Math.max(0, Math.round(intensity * 255)));
        const colorIndex = idx * 3;

        pixels[px + 0] = this.palette[colorIndex + 0];
        pixels[px + 1] = this.palette[colorIndex + 1];
        pixels[px + 2] = this.palette[colorIndex + 2];
        pixels[px + 3] = 255;
      }
    }

    this.waterfallCtx.putImageData(this.waterfallImage, 0, 0);

    this.ctx.save();
    this.ctx.translate(x, y);
    this.ctx.imageSmoothingEnabled = false;

    if (options.frequencyScale === 'linear') {
      const srcX = options.zoomStart * this.bins;
      const srcWidth = (options.zoomEnd - options.zoomStart) * this.bins;
      this.ctx.drawImage(this.waterfallCanvas, srcX, 0, srcWidth, this.rows, 0, 0, width, height);
    } else {
      for (let px = 0; px < width; px += 1) {
        const mapped = mapXNormToFreqNorm(px / Math.max(1, width - 1), 'log', options.sampleRate);
        const freqNorm = options.zoomStart + mapped * (options.zoomEnd - options.zoomStart);
        const srcX = Math.min(this.bins - 1, Math.max(0, Math.round(freqNorm * (this.bins - 1))));
        this.ctx.drawImage(this.waterfallCanvas, srcX, 0, 1, this.rows, px, 0, 1, height);
      }
    }

    this.ctx.restore();
  }

  capturePng(): string {
    return this.canvas.toDataURL('image/png');
  }

  dispose(): void {
    // No GPU resources to release.
  }
}
