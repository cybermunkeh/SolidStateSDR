import { Rsp1HardwareControl } from '../types';

const RSP1_MIN_FREQUENCY_HZ = 10_000;
const RSP1_MAX_FREQUENCY_HZ = 2_000_000_000;
export const RSP1_LO_OFFSET_HZ = 11_000;

export function deriveRsp1LoOffsetHz(control: Rsp1HardwareControl): number {
  const magnitude = RSP1_LO_OFFSET_HZ;
  if (control.centerFrequencyHz + magnitude <= RSP1_MAX_FREQUENCY_HZ) return magnitude;
  if (control.centerFrequencyHz - magnitude >= RSP1_MIN_FREQUENCY_HZ) return -magnitude;
  return 0;
}

export function applyRsp1LoOffset(control: Rsp1HardwareControl, offsetHz: number): Rsp1HardwareControl {
  return {
    ...control,
    centerFrequencyHz: control.centerFrequencyHz + offsetHz
  };
}
