import { describe, expect, it } from 'vitest';
import { SpectrumAnalyzer } from '../src/dsp/SpectrumAnalyzer';
import { Rsp1IqDataPlane } from '../src/sdr/Rsp1IqDataPlane';

const FFT_SIZE = 16_384;
const SAMPLE_RATE = 2_000_000;
const FRAME_COUNT = 50;

function createIqChunk(complexSamples: number): Uint8Array {
  const iq = new Uint8Array(complexSamples * 2);
  for (let sample = 0; sample < complexSamples; sample += 1) {
    const phase = (sample * Math.PI * 2 * 97) / 2048;
    iq[sample * 2] = Math.round(127.5 + Math.cos(phase) * 72);
    iq[sample * 2 + 1] = Math.round(127.5 + Math.sin(phase) * 72);
  }
  return iq;
}

function runBrowserIqPipeline(): number {
  const plane = new Rsp1IqDataPlane();
  const analyzer = new SpectrumAnalyzer({
    fftSize: FFT_SIZE,
    sampleRate: SAMPLE_RATE,
    windowFunction: 'hann',
    smoothing: 0.01,
    minDb: -80,
    maxDb: -10,
    gain: 1,
    peakHold: true,
    dcRemove: true,
    frequencyShiftHz: 11_000,
    peakDecayPerFrame: 0.003
  });
  const chunk = createIqChunk(40_000);
  let elapsedMs = 0;

  for (let frame = 0; frame < FRAME_COUNT; frame += 1) {
    plane.ingestUnsigned8(chunk);
    const startedAt = performance.now();
    const iq = plane.latestFrame(FFT_SIZE);
    if (!iq) throw new Error('Missing IQ frame for baseline benchmark.');
    analyzer.analyzeIq(iq);
    elapsedMs += performance.now() - startedAt;
  }

  return elapsedMs;
}

describe('RSP1 browser IQ to FFT baseline', () => {
  it('measures the current browser-side acquisition and FFT path', () => {
    // Warmup avoids timing V8 compilation instead of steady-state DSP work.
    runBrowserIqPipeline();
    const elapsedMs = runBrowserIqPipeline();
    const millisecondsPerFrame = elapsedMs / FRAME_COUNT;
    console.info(`[perf] JS RSP1 IQ pipeline: ${millisecondsPerFrame.toFixed(3)} ms/frame at ${FFT_SIZE} points`);

    // This catches a catastrophic regression while retaining the measurement
    // as a portable baseline for native-engine comparisons.
    expect(millisecondsPerFrame).toBeLessThan(100);
  });
});
