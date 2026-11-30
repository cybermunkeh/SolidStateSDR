import { describe, expect, it } from 'vitest';
import { Rsp1IqDataPlane } from '../src/sdr/Rsp1IqDataPlane';

const CAPACITY = 1 << 19;
const INGEST_ITERATIONS = 200;
const READ_ITERATIONS = 400;
const FRAME_SIZE = 16_384;

function runLegacyIqWorkload(chunk: Uint8Array): number {
  const ring = new Float32Array(CAPACITY * 2);
  const output = new Float32Array(FRAME_SIZE * 2);
  let writeComplex = 0;
  const startedAt = performance.now();
  for (let iteration = 0; iteration < INGEST_ITERATIONS; iteration += 1) {
    for (let index = 0; index < chunk.length / 2; index += 1) {
      const target = writeComplex * 2;
      ring[target] = (chunk[index * 2] - 127.5) / 127.5;
      ring[target + 1] = (chunk[index * 2 + 1] - 127.5) / 127.5;
      writeComplex = (writeComplex + 1) % CAPACITY;
    }
  }
  for (let iteration = 0; iteration < READ_ITERATIONS; iteration += 1) {
    let source = (writeComplex - FRAME_SIZE - iteration * 512 + CAPACITY) % CAPACITY;
    for (let index = 0; index < FRAME_SIZE; index += 1) {
      output[index * 2] = ring[source * 2];
      output[index * 2 + 1] = ring[source * 2 + 1];
      source = (source + 1) % CAPACITY;
    }
  }
  return performance.now() - startedAt;
}

function runOptimizedIqWorkload(chunk: Uint8Array): number {
  const plane = new Rsp1IqDataPlane();
  const startedAt = performance.now();
  for (let iteration = 0; iteration < INGEST_ITERATIONS; iteration += 1) plane.ingestUnsigned8(chunk);
  const newestSample = plane.getSampleWindow().newestSample;
  for (let iteration = 0; iteration < READ_ITERATIONS; iteration += 1) {
    if (!plane.frameEndingAt(FRAME_SIZE, newestSample - iteration * 512)) throw new Error('Missing FFT frame');
  }
  return performance.now() - startedAt;
}

describe('Rsp1IqDataPlane performance', () => {
  it('is at least 20% faster than the former per-sample ring path', () => {
    const chunk = new Uint8Array(32_768 * 2);
    for (let index = 0; index < chunk.length; index += 1) chunk[index] = index & 0xff;

    // Warm both implementations so the comparison measures steady-state DSP.
    runOptimizedIqWorkload(chunk);
    runLegacyIqWorkload(chunk);
    const optimizedMs = runOptimizedIqWorkload(chunk);
    const legacyMs = runLegacyIqWorkload(chunk);

    expect(optimizedMs).toBeLessThan(legacyMs * 0.8);
  });
});
