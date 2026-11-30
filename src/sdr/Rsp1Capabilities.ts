import { Rsp1HardwareControl } from '../types';

const ORIGINAL_RSP1_LNA_STATES = [0, 1, 2, 3] as const;

function consecutiveStates(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index);
}

/** SDRplay API v3.15: RSP1 has four states; RSP1A/RSP1B vary by RF band. */
export function availableRsp1LnaStates(hardwareVersion: number, centerFrequencyHz: number): readonly number[] {
  if (hardwareVersion !== 255) return ORIGINAL_RSP1_LNA_STATES;

  if (centerFrequencyHz < 60_000_000) return consecutiveStates(7);
  if (centerFrequencyHz < 420_000_000) return consecutiveStates(10);
  if (centerFrequencyHz < 1_000_000_000) return consecutiveStates(8);
  return consecutiveStates(7);
}

export function normalizeRsp1FrontEnd(control: Rsp1HardwareControl, hardwareVersion: number): Rsp1HardwareControl {
  const lnaStates = availableRsp1LnaStates(hardwareVersion, control.centerFrequencyHz);
  const highestLnaState = lnaStates.at(-1) ?? 0;
  return {
    ...control,
    gainReductionDb: Math.max(20, Math.min(59, Math.round(control.gainReductionDb))),
    lnaState: Math.max(0, Math.min(highestLnaState, Math.round(control.lnaState ?? 0)))
  };
}
