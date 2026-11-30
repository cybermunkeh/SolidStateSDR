import { SpectrumAnalyzer, SpectrumAnalyzerConfig } from './SpectrumAnalyzer';
import type { SpectrumFrameMetadata } from './SpectrumWorkerClient';

type WorkerRequest =
  | { type: 'config'; config: SpectrumAnalyzerConfig }
  | {
      type: 'analyze';
      generation: number;
      requestId: number;
      frame: ArrayBuffer;
      metadata: SpectrumFrameMetadata;
    }
  | { type: 'reset' };

interface WorkerResponse {
  type: 'frame';
  generation: number;
  requestId: number;
  normalized: ArrayBuffer;
  peakNormalized: ArrayBuffer;
  metadata: SpectrumFrameMetadata;
}

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
let analyzer: SpectrumAnalyzer | null = null;

scope.onmessage = (event): void => {
  const message = event.data;
  if (message.type === 'config') {
    if (analyzer) analyzer.updateConfig(message.config);
    else analyzer = new SpectrumAnalyzer(message.config);
    return;
  }
  if (message.type === 'reset') {
    analyzer?.clearState();
    return;
  }
  if (!analyzer) return;

  const analyzed = analyzer.analyzeIq(new Float32Array(message.frame));
  const normalized = new Float32Array(analyzed.normalized);
  const peakNormalized = new Float32Array(analyzed.peakNormalized);
  scope.postMessage({
    type: 'frame',
    generation: message.generation,
    requestId: message.requestId,
    normalized: normalized.buffer,
    peakNormalized: peakNormalized.buffer,
    metadata: message.metadata
  }, [normalized.buffer, peakNormalized.buffer]);
};
