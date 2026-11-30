import { describe, expect, it } from 'vitest';
import { availableRsp1LnaStates, normalizeRsp1FrontEnd } from './Rsp1Capabilities';

describe('RSP1 front-end capabilities', () => {
  it('limits the original RSP1 to its four valid LNA stages', () => {
    expect(availableRsp1LnaStates(1, 433_920_000)).toEqual([0, 1, 2, 3]);
  });

  it('uses the RSP1A band-dependent LNA ranges', () => {
    expect(availableRsp1LnaStates(255, 10_000_000)).toHaveLength(7);
    expect(availableRsp1LnaStates(255, 100_000_000)).toHaveLength(10);
    expect(availableRsp1LnaStates(255, 900_000_000)).toHaveLength(8);
    expect(availableRsp1LnaStates(255, 1_500_000_000)).toHaveLength(7);
  });

  it('normalizes invalid gain and LNA values before they reach the control plane', () => {
    expect(normalizeRsp1FrontEnd({ centerFrequencyHz: 433_920_000, sampleRate: 2_000_000, gainReductionDb: 0, lnaState: 9 }, 1)).toMatchObject({ gainReductionDb: 20, lnaState: 3 });
  });
});
