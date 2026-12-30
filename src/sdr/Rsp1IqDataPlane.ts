const CS8_TO_FLOAT = Float32Array.from({ length: 256 }, (_, x) => (x < 128 ? x : x-256)/128);
const BUFFER_COMPLEX_SAMPLES = 1 << 19;
const U8_TO_FLOAT = Float32Array.from({ length: 256 }, (_, value) => (value - 127.5) / 127.5);

export interface IqSampleWindow {
  oldestSample: number;
  newestSample: number;
}

// The data plane owns IQ ingestion and the latest-frame view. It has no
// knowledge of tuning, gain, demodulation, UI state, or bridge commands.
export class Rsp1IqDataPlane {
  private readonly capacity: number;
  private readonly ring: Float32Array;
  private readonly frameCache = new Map<number, Float32Array>();
  private writeComplex = 0;
  private availableComplex = 0;
  private newestSample = 0;

  constructor(capacity = BUFFER_COMPLEX_SAMPLES) {
    this.capacity = capacity;
    this.ring = new Float32Array(capacity * 2);
  }

  ingestUnsigned8(bytes: Uint8Array, firstSample = this.newestSample, signed = false): void {
    const values = signed ? CS8_TO_FLOAT : U8_TO_FLOAT;
    const complexCount = bytes.length >> 1;
    if (firstSample !== this.newestSample) {
      this.availableComplex = 0;
      this.writeComplex = firstSample % this.capacity;
    }

    // Convert in contiguous ring segments. Keeping modulo arithmetic out of
    // the per-sample loop matters at multi-megasample RSP1 rates.
    let sourceComplex = Math.max(0, complexCount - this.capacity);
    if (sourceComplex > 0) this.writeComplex = (this.writeComplex + sourceComplex) % this.capacity;
    let remaining = complexCount - sourceComplex;
    while (remaining > 0) {
      const segmentLength = Math.min(remaining, this.capacity - this.writeComplex);
      let sourceByte = sourceComplex * 2;
      let targetFloat = this.writeComplex * 2;
      const targetEnd = targetFloat + segmentLength * 2;
      while (targetFloat < targetEnd) {
        this.ring[targetFloat] = values[bytes[sourceByte]];
        this.ring[targetFloat + 1] = values[bytes[sourceByte + 1]];
        sourceByte += 2;
        targetFloat += 2;
      }
      sourceComplex += segmentLength;
      remaining -= segmentLength;
      this.writeComplex += segmentLength;
      if (this.writeComplex === this.capacity) this.writeComplex = 0;
    }
    this.availableComplex = Math.min(this.capacity, this.availableComplex + complexCount);
    this.newestSample = firstSample + complexCount;
  }

  latestFrame(complexCount: number): Float32Array | null {
    return this.frameEndingAt(complexCount, this.newestSample);
  }

  frameEndingAt(complexCount: number, endSample: number): Float32Array | null {
    const oldestSample = this.newestSample - this.availableComplex;
    if (complexCount <= 0 || complexCount > this.capacity || endSample > this.newestSample || endSample - complexCount < oldestSample) return null;

    let output = this.frameCache.get(complexCount);
    if (!output) {
      output = new Float32Array(complexCount * 2);
      this.frameCache.set(complexCount, output);
    }

    const source = ((endSample - complexCount) % this.capacity + this.capacity) % this.capacity;
    const firstLength = Math.min(complexCount, this.capacity - source);
    output.set(this.ring.subarray(source * 2, (source + firstLength) * 2), 0);
    if (firstLength < complexCount) {
      output.set(this.ring.subarray(0, (complexCount - firstLength) * 2), firstLength * 2);
    }
    return output;
  }

  getSampleWindow(): IqSampleWindow {
    return { oldestSample: this.newestSample - this.availableComplex, newestSample: this.newestSample };
  }

  reset(): void {
    this.writeComplex = 0;
    this.availableComplex = 0;
    this.newestSample = 0;
  }
}
