import { describe, expect, it } from 'vitest';
import { detectClassicInquiry } from './ClassicInquiry';

function wave(invert = false, corrupt = false): ArrayBuffer {
  const bits = [...'5475c58cc73345e72'].flatMap(n => {
    const b = parseInt(n, 16);
    return [3, 2, 1, 0].map(k => (b >>> k) & 1);
  });
  if (corrupt) bits[29] ^= 1;
  const samples = new Int8Array((bits.length * 16 + 34) * 2);
  let phase = 0;
  for (let i = 0; i < samples.length / 2; i++) {
    const bit = bits[Math.floor((i - 9) / 16)];
    phase += bit === undefined ? 0 : (bit * 2 - 1) * 2 * Math.PI * 160000 / 16e6;
    samples[i * 2] = Math.round(Math.cos(phase) * 110);
    samples[i * 2 + 1] = Math.round(Math.sin(phase) * (invert ? -110 : 110));
  }
  return samples.buffer;
}

describe('BR inquiry detector', () => {
  it('finds the Bluetooth SIG GIAC vector in both I/Q orientations', () => {
    expect(detectClassicInquiry(wave(), 16e6)).toHaveLength(1);
    expect(detectClassicInquiry(wave(true), 16e6)).toHaveLength(1);
  });
  it('rejects a damaged access code', () => {
    expect(detectClassicInquiry(wave(false, true), 16e6)).toEqual([]);
  });
});
