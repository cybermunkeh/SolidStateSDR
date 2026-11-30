import { FrequencyScale, ViewMode } from '../../types';

export interface WaterfallRowMetadata {
  endSample: number;
  sampleRate: number;
}

export interface WaterfallTimelineStatus {
  linesPerSecond: number;
  historyRows: number;
  validRows: number;
  gapRows: number;
  newestEndSample: number | null;
  newestTimeSeconds: number | null;
}

export interface Waterfall3dCamera {
  yaw: number;
  pitch: number;
  zoom: number;
  panX: number;
  heightScale: number;
  timeScale: number;
}

export interface RenderFrameOptions {
  viewMode: ViewMode;
  frequencyScale: FrequencyScale;
  persistence: number;
  showPeaks: boolean;
  sampleRate: number;
  zoomStart: number;
  zoomEnd: number;
  spectrumSplitRatio: number;
  waterfallBlackPoint: number;
  waterfallWhitePoint: number;
  waterfallGamma: number;
  /** Optional perspective projection over the same native waterfall texture. */
  waterfall3d: boolean;
  waterfall3dCamera: Waterfall3dCamera;
}

export interface SpectrogramRenderer {
  readonly isWebGL: boolean;

  /**
   * Configures the FFT transform size separately from the number of bins that
   * are actually displayed. Complex IQ uses fftSize bins; a real-valued audio
   * FFT normally uses fftSize / 2 + 1 bins.
   */
  setGeometry(fftSize: number, binCount: number): void;

  setWaterfallLineRate(linesPerSecond: number): void;
  setPalette(palette: Uint8Array): void;
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  updateSpectrum(normalized: Float32Array, peak: Float32Array | null): void;
  appendWaterfallRow(normalized: Float32Array, metadata?: WaterfallRowMetadata): void;
  /** Native RSP1 DSP frames are already quantized for the GL R8 textures. */
  updateSpectrumBytes(normalized: Uint8Array, peak: Uint8Array | null): void;
  appendWaterfallRowBytes(normalized: Uint8Array, metadata?: WaterfallRowMetadata): void;

  /**
   * Advances the exact waterfall clock across missing DSP/transport rows.
   * Implementations render an explicit data-gap marker; they must not copy a
   * previous FFT row or present missing samples as RF energy.
   */
  advanceWaterfallRows(rows: number): void;

  getWaterfallTimelineStatus(): WaterfallTimelineStatus;

  clearWaterfall(): void;
  render(options: RenderFrameOptions): void;
  capturePng(): string;
  dispose(): void;
}
