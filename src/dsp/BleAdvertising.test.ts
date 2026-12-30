import { describe, expect, it } from 'vitest';
import { decodeBleAdvertising } from './BleAdvertising';

// Fixed legacy packet: random AdvA c0:05:04:03:02:01, flags AD 02 01 06.
// On-air data for channel 37 and 39; AA and preamble are not whitened.
const vectors = {
  37: 'cf db 56 a3 3e a3 63 70 77 30 17 b6 17 33',
  39: '5d 3e 4b 5d 86 f2 99 5a c3 d7 c3 ba a1 1d'
};
function signal(channel: keyof typeof vectors, invert = false, corrupt = false): ArrayBuffer {
  const bytes = [0xaa, 0xd6, 0xbe, 0x89, 0x8e, ...vectors[channel].split(' ').map(byte => parseInt(byte, 16))];
  if (corrupt) bytes[bytes.length - 1] ^= 0x20;
  const sps = 8;
  const freq = bytes.flatMap(byte => Array.from({ length: 8 }, (_, bit) =>
    Array<number>(sps).fill((((byte >>> bit) & 1) * 2 - 1) * 250000))).flat();
  const input = new Float32Array((freq.length + 20) * 2);
  let phase = 0;
  for (let n = 0; n < input.length / 2; n++) {
    let shaped = 0, weight = 0;
    for (let k = -5; k <= 5; k++) {
      const w = Math.exp(-k * k / 8);
      shaped += w * (freq[n - 7 + k] ?? 0);
      weight += w;
    }
    phase += (shaped / weight + (invert ? -17000 : 17000)) * Math.PI * 2 / 8e6;
    input[2*n] = Math.cos(phase);
    input[2*n+1] = Math.sin(phase) * (invert ? -1 : 1);
  }
  return input.buffer;
}

describe('BLE advertising file decoder', () => {
  it('demodulates GFSK and validates a channel 37 packet', () => {
    const packets = decodeBleAdvertising(signal(37), 'cf32', 8e6, 37, 17000);
    expect(packets).toHaveLength(1);
    expect(packets[0]).toMatchObject({ type: 'ADV_NONCONN_IND', address: 'c0:05:04:03:02:01', randomAddress: true, payloadHex: '02 01 06' });
  });
  it('recognizes inverted Q and rejects incorrect whitening', () => {
    expect(decodeBleAdvertising(signal(39, true), 'cf32', 8e6, 39, 17000)).toHaveLength(1);
    expect(decodeBleAdvertising(signal(39, true), 'cf32', 8e6, 38, 17000)).toEqual([]);
  });
  it('rejects broken CRCs and insufficient capture rates', () => {
    expect(decodeBleAdvertising(signal(37, false, true), 'cf32', 8e6, 37, 17000)).toEqual([]);
    expect(() => decodeBleAdvertising(signal(37), 'cf32', 500000, 37)).toThrow('2–80 MS/s');
  });
  it('accepts ESP IQ32 and signed CS8 recordings', () => {
    const cf = new Float32Array(signal(37));
    const cs = Int8Array.from(cf, n => Math.round(n * 127));
    const raw = new Uint32Array(cf.length / 2);
    for (let n = 0; n < raw.length; n++)
      raw[n] = (Math.round(cf[2*n] * 511) & 1023) | ((Math.round(cf[2*n+1] * 511) & 1023) << 10);
    expect(decodeBleAdvertising(raw.buffer, 'iq32', 8e6, 37, 17000)).toHaveLength(1);
    expect(decodeBleAdvertising(cs.buffer, 'cs8', 8e6, 37, 17000)).toHaveLength(1);
  });
});
