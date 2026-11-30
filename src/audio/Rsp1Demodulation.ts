import { DemodulationMode } from '../types';

const WFM_PROCESSING_RATE = 192_000;
const NARROW_PROCESSING_RATE = 48_000;

export const DEFAULT_DEMODULATION_BANDWIDTH_HZ: Record<DemodulationMode, number> = {
  am: 10_000,
  nfm: 12_500,
  wfm: 180_000,
  lsb: 3_000,
  usb: 3_000,
  cw: 500
};

export function deriveRsp1DemodulationCount(
  mode: DemodulationMode,
  inputCount: number,
  outputCount: number,
  outputRate: number,
  bandwidthHz = DEFAULT_DEMODULATION_BANDWIDTH_HZ[mode]
): number {
  // The receiver works with complex IQ, so the occupied bandwidth is the
  // useful sampling-rate target. A small guard band keeps the very cheap
  // averaging decimator from cutting the passband at its edge.
  const ceiling = mode === 'wfm' ? WFM_PROCESSING_RATE : NARROW_PROCESSING_RATE;
  const targetRate = Math.min(ceiling, Math.max(8_000, Math.round(bandwidthHz * 1.2)));
  const rateRatio = targetRate / Math.max(1, outputRate);
  return Math.min(
    Math.max(1, Math.floor(inputCount)),
    Math.max(1, Math.ceil(outputCount * rateRatio))
  );
}
