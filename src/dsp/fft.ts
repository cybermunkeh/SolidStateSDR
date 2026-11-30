function isPowerOfTwo(value: number): boolean {
  return value > 0 && (value & (value - 1)) === 0;
}

export class FFT {
  readonly size: number;
  private readonly bitReverse: Uint32Array;
  private readonly cosTable: Float32Array;
  private readonly sinTable: Float32Array;

  constructor(size: number) {
    if (!isPowerOfTwo(size)) {
      throw new Error(`FFT size must be a power of two. Received ${size}.`);
    }

    this.size = size;
    this.bitReverse = new Uint32Array(size);
    this.cosTable = new Float32Array(size / 2);
    this.sinTable = new Float32Array(size / 2);

    const bits = Math.log2(size);
    for (let i = 0; i < size; i += 1) {
      let reversed = 0;
      for (let bit = 0; bit < bits; bit += 1) {
        reversed = (reversed << 1) | ((i >>> bit) & 1);
      }
      this.bitReverse[i] = reversed;
    }

    for (let i = 0; i < size / 2; i += 1) {
      const angle = (-2 * Math.PI * i) / size;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }
  }

  forwardReal(input: Float32Array, outReal: Float32Array, outImag: Float32Array): void {
    const n = this.size;
    if (input.length !== n || outReal.length !== n || outImag.length !== n) {
      throw new Error('FFT buffers must match FFT size.');
    }

    for (let i = 0; i < n; i += 1) {
      const idx = this.bitReverse[i];
      outReal[i] = input[idx];
      outImag[i] = 0;
    }

    for (let len = 2; len <= n; len <<= 1) {
      const halfLen = len >> 1;
      const tableStep = n / len;

      for (let i = 0; i < n; i += len) {
        let tableIndex = 0;

        for (let j = 0; j < halfLen; j += 1) {
          const evenIndex = i + j;
          const oddIndex = evenIndex + halfLen;

          const oddReal = outReal[oddIndex];
          const oddImag = outImag[oddIndex];

          const twiddleReal = this.cosTable[tableIndex];
          const twiddleImag = this.sinTable[tableIndex];

          const tReal = oddReal * twiddleReal - oddImag * twiddleImag;
          const tImag = oddReal * twiddleImag + oddImag * twiddleReal;

          const evenReal = outReal[evenIndex];
          const evenImag = outImag[evenIndex];

          outReal[evenIndex] = evenReal + tReal;
          outImag[evenIndex] = evenImag + tImag;
          outReal[oddIndex] = evenReal - tReal;
          outImag[oddIndex] = evenImag - tImag;

          tableIndex += tableStep;
        }
      }
    }
  }

  forwardComplex(inputInterleaved: Float32Array, outReal: Float32Array, outImag: Float32Array): void {
    const n = this.size;
    if (inputInterleaved.length !== n * 2 || outReal.length !== n || outImag.length !== n) {
      throw new Error('Complex FFT buffers must match FFT size.');
    }

    for (let i = 0; i < n; i += 1) {
      const source = this.bitReverse[i] * 2;
      outReal[i] = inputInterleaved[source];
      outImag[i] = inputInterleaved[source + 1];
    }

    for (let len = 2; len <= n; len <<= 1) {
      const halfLen = len >> 1;
      const tableStep = n / len;
      for (let i = 0; i < n; i += len) {
        let tableIndex = 0;
        for (let j = 0; j < halfLen; j += 1) {
          const evenIndex = i + j;
          const oddIndex = evenIndex + halfLen;
          const oddReal = outReal[oddIndex];
          const oddImag = outImag[oddIndex];
          const tReal = oddReal * this.cosTable[tableIndex] - oddImag * this.sinTable[tableIndex];
          const tImag = oddReal * this.sinTable[tableIndex] + oddImag * this.cosTable[tableIndex];
          const evenReal = outReal[evenIndex];
          const evenImag = outImag[evenIndex];
          outReal[evenIndex] = evenReal + tReal;
          outImag[evenIndex] = evenImag + tImag;
          outReal[oddIndex] = evenReal - tReal;
          outImag[oddIndex] = evenImag - tImag;
          tableIndex += tableStep;
        }
      }
    }
  }
}
