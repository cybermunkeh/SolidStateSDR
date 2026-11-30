import { describe, expect, it } from 'vitest';
import { Rsp1IqDataPlane } from './Rsp1IqDataPlane';

describe('Rsp1IqDataPlane', () => {
  it('reads an FFT frame at an absolute sample endpoint', () => {
    const plane = new Rsp1IqDataPlane(8);
    plane.ingestUnsigned8(new Uint8Array([0, 255, 64, 192, 128, 127, 255, 0]), 100);

    expect(plane.getSampleWindow()).toEqual({ oldestSample: 100, newestSample: 104 });
    expect(Array.from(plane.frameEndingAt(2, 103) ?? [])).toEqual([
      expect.closeTo((64 - 127.5) / 127.5, 6),
      expect.closeTo((192 - 127.5) / 127.5, 6),
      expect.closeTo((128 - 127.5) / 127.5, 6),
      expect.closeTo((127 - 127.5) / 127.5, 6)
    ]);
  });

  it('exposes a transport gap instead of treating both sides as contiguous', () => {
    const plane = new Rsp1IqDataPlane(8);
    plane.ingestUnsigned8(new Uint8Array([0, 0, 1, 1]), 10);
    plane.ingestUnsigned8(new Uint8Array([2, 2, 3, 3]), 20);

    expect(plane.getSampleWindow()).toEqual({ oldestSample: 20, newestSample: 22 });
    expect(plane.frameEndingAt(4, 22)).toBeNull();
  });

  it('keeps the newest samples when a transport chunk exceeds ring capacity', () => {
    const plane = new Rsp1IqDataPlane(2);
    plane.ingestUnsigned8(new Uint8Array([0, 1, 2, 3, 4, 5]), 10);

    expect(plane.getSampleWindow()).toEqual({ oldestSample: 11, newestSample: 13 });
    expect(Array.from(plane.latestFrame(2) ?? [])).toEqual([
      expect.closeTo((2 - 127.5) / 127.5, 6),
      expect.closeTo((3 - 127.5) / 127.5, 6),
      expect.closeTo((4 - 127.5) / 127.5, 6),
      expect.closeTo((5 - 127.5) / 127.5, 6)
    ]);
  });

});
