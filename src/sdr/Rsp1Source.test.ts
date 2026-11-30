import { describe, expect, it } from 'vitest';
import { Rsp1Source } from './Rsp1Source';
import type { Rsp1NativeSpectrumFrame } from './Rsp1NativeProtocol';

function spectrumFrame(endSample: number): Rsp1NativeSpectrumFrame {
  return {
    type: 'spectrum',
    endSample,
    sampleRate: 2_000_000,
    fftSize: 4,
    gapRowsBefore: 0,
    droppedCaptureSamples: 0,
    droppedDisplayFrames: 0,
    normalized: new Uint8Array(4),
    peaks: new Uint8Array(4)
  };
}

describe('Rsp1Source native spectrum queue', () => {
  it('releases at most one waterfall row per renderer frame', () => {
    const source = new Rsp1Source() as unknown as {
      connected: boolean;
      nativeDspActive: boolean;
      nativeSpectrumFrames: Rsp1NativeSpectrumFrame[];
      takeNativeSpectrumFrames(): Rsp1NativeSpectrumFrame[];
    };
    source.connected = true;
    source.nativeDspActive = true;
    source.nativeSpectrumFrames = [spectrumFrame(40_000), spectrumFrame(80_000), spectrumFrame(120_000)];

    expect(source.takeNativeSpectrumFrames().map((frame) => frame.endSample)).toEqual([40_000]);
    expect(source.takeNativeSpectrumFrames().map((frame) => frame.endSample)).toEqual([80_000]);
    expect(source.takeNativeSpectrumFrames().map((frame) => frame.endSample)).toEqual([120_000]);
  });
});
