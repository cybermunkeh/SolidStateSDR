import { describe, expect, it } from 'vitest';
import {
  RSP1_NATIVE_FRAME_HEADER_BYTES,
  RSP1_NATIVE_FRAME_MAGIC,
  RSP1_NATIVE_FRAME_VERSION,
  parseRsp1NativeFrame
} from './Rsp1NativeProtocol';

function nativeHeader(type: number, payloadBytes: number): ArrayBuffer {
  const buffer = new ArrayBuffer(RSP1_NATIVE_FRAME_HEADER_BYTES + payloadBytes);
  const view = new DataView(buffer);
  view.setUint32(0, RSP1_NATIVE_FRAME_MAGIC, true);
  view.setUint16(4, RSP1_NATIVE_FRAME_VERSION, true);
  view.setUint16(6, type, true);
  view.setUint32(8, payloadBytes, true);
  view.setBigUint64(12, 123_456n, true);
  view.setUint32(20, 2_000_000, true);
  return buffer;
}

describe('RSP1 native frame protocol', () => {
  it('reads the optional linear power plane without copying', () => {
    const buffer=nativeHeader(1,16+4*6);
    new DataView(buffer).setUint32(28,4,true);
    new Float32Array(buffer,52).set([1e-14,1,2,3]);
    const f=parseRsp1NativeFrame(buffer);
    if(f?.type!=='spectrum')throw Error('missing spectrum');
    expect(f.power?.buffer).toBe(buffer);
    expect(f.power?.[0]).toBe(Math.fround(1e-14));
  });
  it('parses compact Uint8 spectrum and peak planes without conversion', () => {
    const fftSize = 4;
    const buffer = nativeHeader(1, 16 + fftSize * 2);
    const view = new DataView(buffer);
    const payload = RSP1_NATIVE_FRAME_HEADER_BYTES;
    view.setUint32(payload, fftSize, true);
    view.setUint32(payload + 4, 3, true);
    view.setUint32(payload + 8, 12, true);
    view.setUint32(payload + 12, 2, true);
    new Uint8Array(buffer, payload + 16, fftSize).set([1, 2, 3, 4]);
    new Uint8Array(buffer, payload + 20, fftSize).set([5, 6, 7, 8]);

    const frame = parseRsp1NativeFrame(buffer);
    expect(frame).toMatchObject({ type: 'spectrum', endSample: 123_456, fftSize, gapRowsBefore: 3, droppedCaptureSamples: 12 });
    if (frame?.type !== 'spectrum') throw new Error('Expected spectrum frame.');
    expect([...frame.normalized]).toEqual([1, 2, 3, 4]);
    expect([...frame.peaks]).toEqual([5, 6, 7, 8]);
  });

  it('parses channelized S16 IQ for the lightweight browser audio sink', () => {
    const buffer = nativeHeader(2, 8 + 8);
    const view = new DataView(buffer);
    const payload = RSP1_NATIVE_FRAME_HEADER_BYTES;
    view.setUint32(payload, 2, true);
    view.setUint32(payload + 4, 48_000, true);
    new Int16Array(buffer, payload + 8, 4).set([100, -100, 200, -200]);

    const frame = parseRsp1NativeFrame(buffer);
    expect(frame).toMatchObject({ type: 'audioIq', endSample: 123_456, sampleRate: 48_000 });
    if (frame?.type !== 'audioIq') throw new Error('Expected audio IQ frame.');
    expect([...frame.iq]).toEqual([100, -100, 200, -200]);
  });
});
