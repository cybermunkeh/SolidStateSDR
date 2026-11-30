export interface SampleTimebaseConfig {
  sampleRate: number;
  fftSize: number;
  linesPerSecond: number;
}

export interface PlannedSampleFrame {
  /** Absolute complex-sample counter at the end of the FFT window. */
  endSample: number;

  /**
   * Number of nominal waterfall rows that elapsed immediately before this
   * frame but could not be analyzed. The renderer represents these rows as a
   * dedicated data-gap pattern instead of RF samples.
   */
  gapRowsBefore: number;
}

export interface SamplePlan {
  frames: PlannedSampleFrame[];

  /** Number of newly detected missing rows during this planning call. */
  droppedLines: number;
}

export const WATERFALL_DISPLAY_LINES_PER_SECOND = 50;

export interface WaterfallTimebase {
  hopSamples: number;
  linesPerSecond: number;
  lineMilliseconds: number;
  fftWindowMilliseconds: number;
  binWidthHz: number;
  windowToHopRatio: number;
}

export function deriveWaterfallTimebase(sampleRate: number, fftSize: number): WaterfallTimebase {
  const safeSampleRate = Math.max(1, sampleRate);
  const safeFftSize = Math.max(1, Math.round(fftSize));
  const hopSamples = Math.max(1, Math.round(safeSampleRate / WATERFALL_DISPLAY_LINES_PER_SECOND));
  return {
    hopSamples,
    linesPerSecond: WATERFALL_DISPLAY_LINES_PER_SECOND,
    lineMilliseconds: 1000 / WATERFALL_DISPLAY_LINES_PER_SECOND,
    fftWindowMilliseconds: (safeFftSize / safeSampleRate) * 1000,
    binWidthHz: safeSampleRate / safeFftSize,
    windowToHopRatio: safeFftSize / hopSamples
  };
}

export class SampleTimebase {
  readonly hopSamples: number;
  private readonly fftSize: number;
  private nextEndSample: number | null = null;
  private lastNewestSample: number | null = null;
  private pendingGapRows = 0;

  constructor(config: SampleTimebaseConfig) {
    this.fftSize = Math.max(1, Math.round(config.fftSize));
    this.hopSamples = Math.max(1, Math.round(config.sampleRate / config.linesPerSecond));
  }

  plan(newestSample: number, oldestSample: number, maxFrames: number): SamplePlan {
    if (this.lastNewestSample !== null && newestSample < this.lastNewestSample) {
      this.nextEndSample = null;
      this.pendingGapRows = 0;
    }
    this.lastNewestSample = newestSample;

    if (newestSample < this.fftSize || maxFrames < 1) {
      return { frames: [], droppedLines: 0 };
    }

    if (this.nextEndSample === null) {
      const aligned = Math.floor(newestSample / this.hopSamples) * this.hopSamples;
      const endSample = Math.max(this.fftSize, aligned);
      if (endSample > newestSample || endSample - this.fftSize < oldestSample) {
        return { frames: [], droppedLines: 0 };
      }
      this.nextEndSample = endSample + this.hopSamples;
      return {
        frames: [{ endSample, gapRowsBefore: 0 }],
        droppedLines: 0
      };
    }

    let droppedLines = 0;
    const firstCompleteEnd = oldestSample + this.fftSize;
    if (this.nextEndSample < firstCompleteEnd) {
      const skipped = Math.ceil((firstCompleteEnd - this.nextEndSample) / this.hopSamples);
      this.nextEndSample += skipped * this.hopSamples;
      droppedLines += skipped;
    }

    if (this.nextEndSample <= newestSample) {
      const pending = Math.floor((newestSample - this.nextEndSample) / this.hopSamples) + 1;
      if (pending > maxFrames) {
        const skipped = pending - maxFrames;
        this.nextEndSample += skipped * this.hopSamples;
        droppedLines += skipped;
      }
    }

    this.pendingGapRows += droppedLines;

    if (this.nextEndSample > newestSample) {
      return { frames: [], droppedLines };
    }

    const frames: PlannedSampleFrame[] = [];
    while (frames.length < maxFrames && this.nextEndSample <= newestSample) {
      frames.push({
        endSample: this.nextEndSample,
        gapRowsBefore: frames.length === 0 ? this.pendingGapRows : 0
      });
      this.nextEndSample += this.hopSamples;
    }

    if (frames.length > 0) this.pendingGapRows = 0;
    return { frames, droppedLines };
  }
}
