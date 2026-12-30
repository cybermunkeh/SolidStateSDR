export const BLE_CHANNELS = { 37: 2402, 38: 2426, 39: 2480 } as const;
export type BleChannel = keyof typeof BLE_CHANNELS;
export type BleIqFormat = 'cf32' | 'cs8' | 'iq32';
export const BLE_MAX_SAMPLES = 2 ** 21;
const ACCESS_ADDRESS = 0x8e89bed6;
const names: Partial<Record<number, string>> = {
  0: 'ADV_IND', 1: 'ADV_DIRECT_IND', 2: 'ADV_NONCONN_IND', 4: 'SCAN_RSP', 6: 'ADV_SCAN_IND'
};

export interface BleAdvertisement {
  sample: number;
  type: string;
  address: string;
  randomAddress: boolean;
  payloadHex: string;
}

export const bleSampleBytes = { cf32: 8, cs8: 2, iq32: 4 } as const;

function crcByte(crc: number, byte: number): number {
  for (let i = 0; i < 8; i++) {
    const feedback = ((crc >>> 23) ^ (byte >>> i)) & 1;
    crc = ((crc << 1) & 0xffffff) ^ (feedback ? 0x65b : 0);
  }
  return crc;
}

function packetAt(bit: (n: number) => number, available: number, channel: BleChannel) {
  if (available < 88) return null;
  let lfsr = 0x40 | channel;
  const octet = (start: number): number => {
    let value = 0;
    for (let i = 0; i < 8; i++) {
      const whiten = lfsr & 1;
      value |= (bit(start + i) ^ whiten) << i;
      lfsr = (lfsr >>> 1) ^ (whiten ? 0x44 : 0);
    }
    return value;
  };
  const first = octet(0), length = octet(8);
  const type = first & 15;
  if (!names[type] || length < 6 || length > 37 || (type === 1 && length !== 12)
      || available < (length + 5) * 8) return null;
  let crc = crcByte(crcByte(0x555555, first), length);
  const payload = [];
  for (let i = 0; i < length; i++) {
    const value = octet((2 + i) * 8);
    crc = crcByte(crc, value);
    payload.push(value);
  }
  for (let i = 0; i < 3; i++) {
    const value = octet((2 + length + i) * 8);
    for (let j = 0; j < 8; j++)
      if (((value >>> j) & 1) !== ((crc >>> (23 - i * 8 - j)) & 1)) return null;
  }
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return {
    type: names[type]!,
    address: payload.slice(0, 6).reverse().map(hex).join(':'),
    randomAddress: (first & 0x40) !== 0,
    payloadHex: payload.slice(6).map(hex).join(' ')
  };
}

// Single-channel, already channel-centered I/Q. Scan symbol phases and accept
// either I/Q orientation, since some ESP capture paths invert Q.
export function decodeBleAdvertising(buffer: ArrayBuffer, format: BleIqFormat,
  rate: number, channel: BleChannel, offsetHz = 0): BleAdvertisement[] {
  if (!(channel in BLE_CHANNELS)) throw new Error('Use advertising channel 37–39.');
  const { phases, sps } = gfskPhase(buffer, format, rate, offsetHz);
  const samples = phases.length;
  const results: BleAdvertisement[] = [];
  const addresses = new Uint32Array(sps);
  for (let n = sps; n < samples; n++) {
    const phase = n % sps;
    const bit = Number(phases[n] > phases[n - sps]);
    const address = addresses[phase] = ((addresses[phase] >>> 1) | (bit << 31)) >>> 0;
    if (n < 40 * sps || (address !== ACCESS_ADDRESS && address !== (~ACCESS_ADDRESS >>> 0))) continue;
    const available = Math.floor((samples - 1 - n) / sps);
    const polarity = Number(address !== ACCESS_ADDRESS);
    const packet = packetAt(k => {
      const stop = n + (k + 1) * sps;
      return Number(phases[stop] > phases[stop - sps]) ^ polarity;
    }, available, channel);
    const sample = n - 40 * sps;
    if (packet && !results.some(p => Math.abs(p.sample - sample) < 2 * sps)) {
      results.push({ sample, ...packet });
      if (results.length === 200) break;
    }
  }
  return results;
}

export function gfskPhase(buffer: ArrayBuffer, format: BleIqFormat, rate: number, offsetHz: number) {
  const bytes = bleSampleBytes[format];
  const samples = buffer.byteLength / bytes;
  const sps = rate / 1e6;
  if (!Number.isInteger(samples) || samples > BLE_MAX_SAMPLES || samples < 2)
    throw new Error('Expected complete I/Q samples, up to 2,097,152 complex samples.');
  if (!Number.isInteger(sps) || sps < 2 || sps > 80
      || !Number.isFinite(offsetHz) || Math.abs(offsetHz) > 400000)
    throw new Error('Use an integer rate of 2–80 MS/s and residual offset within ±400 kHz.');

  const raw = new DataView(buffer);
  const sign10 = (x: number) => (x << 22) >> 22;
  let prevI = 0, prevQ = 0;
  const phases = new Float64Array(samples);
  const correction = (2 * Math.PI * offsetHz) / rate;
  for (let n = 0; n < samples; n++) {
    const p = n * bytes;
    const word = format === 'iq32' ? raw.getUint32(p, true) : 0;
    const i = format === 'cf32' ? raw.getFloat32(p, true) : format === 'cs8' ? raw.getInt8(p) : sign10(word);
    const q = format === 'cf32' ? raw.getFloat32(p + 4, true) : format === 'cs8' ? raw.getInt8(p + 1) : sign10(word >>> 10);
    if (!Number.isFinite(i) || !Number.isFinite(q)) throw new Error('I/Q contains a nonfinite sample.');
    if (n > 0) phases[n] = phases[n - 1] + Math.atan2(prevI * q - prevQ * i, prevI * i + prevQ * q) - correction;
    prevI = i;
    prevQ = q;
  }
  return { phases, sps };
}
