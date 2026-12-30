import { gfskPhase } from './BleAdvertising';

// Bluetooth Core Vol 2, Part G §3: GIAC in over-the-air bit order.
const GIAC_HIGH = 0x475c58cc;
const GIAC_LOW = 0x73345e72;
export function detectClassicInquiry(buffer: ArrayBuffer, rate: number) {
  const { phases, sps } = gfskPhase(buffer, 'cs8', rate, 0);
  const high = new Uint32Array(sps), low = new Uint32Array(sps), preamble = new Uint8Array(sps);
  const hits: Array<{ sample: number; type: string }> = [];
  for (let n = sps; n < phases.length; n++) {
    const phase = n % sps;
    preamble[phase] = ((preamble[phase] << 1) | (high[phase] >>> 31)) & 15;
    high[phase] = (high[phase] << 1) | (low[phase] >>> 31);
    low[phase] = (low[phase] << 1) | Number(phases[n] > phases[n - sps]);
    if (n < 68 * sps) continue;
    const normal = preamble[phase] === 5 && high[phase] === GIAC_HIGH && low[phase] === GIAC_LOW;
    const inverted = preamble[phase] === 10 && high[phase] === (~GIAC_HIGH >>> 0) && low[phase] === (~GIAC_LOW >>> 0);
    if (!normal && !inverted) continue;
    const sample = n - 68 * sps;
    if (hits.length && sample - hits[hits.length - 1].sample < 2 * sps) continue;
    hits.push({ sample, type: 'Classic GIAC · inquiry access code' });
    if (hits.length === 200) break;
  }
  return hits;
}
