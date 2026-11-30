import { SpectrumAnalyzerConfig } from './SpectrumAnalyzer';

export interface SpectrumFrameMetadata {
  /** Absolute complex-sample counter at the end of this FFT frame. */
  endSample: number;

  /** Sample rate that defines the sample counter's time base. */
  sampleRate: number;

  /** Missing nominal waterfall rows immediately before this frame. */
  gapRowsBefore: number;
}

export interface SpectrumWorkerFrame {
  normalized: Float32Array;
  peakNormalized: Float32Array;
  metadata: SpectrumFrameMetadata;
}

interface WorkerFrameMessage {
  type: 'frame';
  generation: number;
  requestId: number;
  normalized: ArrayBuffer;
  peakNormalized: ArrayBuffer;
  metadata: SpectrumFrameMetadata;
}

const MAX_IN_FLIGHT_FRAMES = 2;

export class SpectrumWorkerClient {
  private readonly worker: Worker;
  private generation = 0;
  private requestId = 0;
  private inFlight = 0;

  constructor(private readonly onFrame: (frame: SpectrumWorkerFrame) => void) {
    this.worker = new Worker(new URL('./SpectrumWorker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (event: MessageEvent<WorkerFrameMessage>): void => {
      const message = event.data;
      if (message.type !== 'frame' || message.generation !== this.generation) return;
      this.inFlight = Math.max(0, this.inFlight - 1);
      this.onFrame({
        normalized: new Float32Array(message.normalized),
        peakNormalized: new Float32Array(message.peakNormalized),
        metadata: message.metadata
      });
    };
  }

  updateConfig(config: SpectrumAnalyzerConfig): void {
    this.worker.postMessage({ type: 'config', config });
  }

  getAvailableSlots(): number {
    return Math.max(0, MAX_IN_FLIGHT_FRAMES - this.inFlight);
  }

  analyze(frame: Float32Array, metadata: SpectrumFrameMetadata): boolean {
    if (this.inFlight >= MAX_IN_FLIGHT_FRAMES) return false;
    const transferableFrame = frame.slice();
    this.inFlight += 1;
    this.requestId += 1;
    this.worker.postMessage({
      type: 'analyze',
      generation: this.generation,
      requestId: this.requestId,
      frame: transferableFrame.buffer,
      metadata
    }, [transferableFrame.buffer]);
    return true;
  }

  reset(): void {
    this.generation += 1;
    this.inFlight = 0;
    this.worker.postMessage({ type: 'reset' });
  }

  dispose(): void {
    this.worker.terminate();
    this.inFlight = 0;
  }
}
