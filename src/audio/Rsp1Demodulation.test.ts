import { describe, expect, it } from 'vitest';
import { deriveRsp1DemodulationCount } from './Rsp1Demodulation';

describe('deriveRsp1DemodulationCount', () => {
  it('caps wide-FM demodulation work at 192 kS/s', () => {
    const inputCount = Math.floor(1024 * 2_000_000 / 48_000);
    expect(deriveRsp1DemodulationCount('wfm', inputCount, 1024, 48_000)).toBe(4096);
  });

  it('uses the default occupied bandwidth for narrow modes', () => {
    const inputCount = Math.floor(1024 * 10_000_000 / 48_000);
    expect(deriveRsp1DemodulationCount('nfm', inputCount, 1024, 48_000)).toBe(320);
    expect(deriveRsp1DemodulationCount('am', inputCount, 1024, 48_000)).toBe(256);
  });

  it('does not invent samples when the SDR input rate is below the target rate', () => {
    expect(deriveRsp1DemodulationCount('wfm', 666, 1024, 48_000)).toBe(666);
  });

  it('reduces narrow-mode work for a selected narrow passband', () => {
    const inputCount = Math.floor(1024 * 2_000_000 / 48_000);
    expect(deriveRsp1DemodulationCount('cw', inputCount, 1024, 48_000, 500)).toBe(171);
  });
});
