import { compareWaveforms } from './TxLab';

self.onmessage = (event: MessageEvent<{
  reference: Float32Array; received: Float32Array; sampleRate: number; radius: number;
}>) => {
  try {
    const { reference, received, sampleRate, radius } = event.data;
    self.postMessage({ result: compareWaveforms(reference, received, sampleRate, radius) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
