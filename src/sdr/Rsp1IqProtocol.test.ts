import { describe, expect, it } from 'vitest';
import { parseRsp1IqFrame, RSP1_IQ_FRAME_HEADER_BYTES, RSP1_IQ_FRAME_MAGIC } from './Rsp1IqProtocol';

describe('parseRsp1IqFrame', () => {
  it('preserves the absolute first-sample sequence and IQ payload', () => {
    const buffer = new ArrayBuffer(RSP1_IQ_FRAME_HEADER_BYTES + 4);
    const view = new DataView(buffer);
    view.setUint32(0, RSP1_IQ_FRAME_MAGIC, true);
    view.setBigUint64(4, 9_007_001n, true);
    new Uint8Array(buffer, RSP1_IQ_FRAME_HEADER_BYTES).set([1, 2, 3, 4]);

    const frame = parseRsp1IqFrame(buffer);
    expect(frame?.firstSample).toBe(9_007_001);
    expect(Array.from(frame?.iq ?? [])).toEqual([1, 2, 3, 4]);
  });
});
