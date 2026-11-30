import { describe, expect, it } from 'vitest';
import { applyRsp1LoOffset, deriveRsp1LoOffsetHz } from './Rsp1Tuning';

describe('RSP1 offset tuning', () => {
  it('places the hardware LO away from the logical tuned frequency', () => {
    const control = { centerFrequencyHz: 100_000_000, sampleRate: 2_000_000, gainReductionDb: 59 };
    const offset = deriveRsp1LoOffsetHz(control);

    expect(offset).toBe(11_000);
    expect(applyRsp1LoOffset(control, offset).centerFrequencyHz).toBe(100_011_000);
    expect(control.centerFrequencyHz).toBe(100_000_000);
  });

  it('uses the SDRUno-style 11 kHz offset at low sample rates too', () => {
    const control = { centerFrequencyHz: 100_000_000, sampleRate: 31_250, gainReductionDb: 59 };
    expect(deriveRsp1LoOffsetHz(control)).toBe(11_000);
  });

  it('reverses the offset near the upper tuning boundary', () => {
    const control = { centerFrequencyHz: 1_999_990_000, sampleRate: 2_000_000, gainReductionDb: 59 };
    expect(deriveRsp1LoOffsetHz(control)).toBe(-11_000);
  });
});
