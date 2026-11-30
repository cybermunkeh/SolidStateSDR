import { describe, expect, it } from 'vitest';
import { Rsp1ControlPlane } from './Rsp1ControlPlane';
import { Rsp1HardwareControl } from '../types';

const hardware: Rsp1HardwareControl = {
  centerFrequencyHz: 100_011_000,
  sampleRate: 2_000_000,
  gainReductionDb: 59,
  lnaState: 0,
  agcMode: 'disabled',
  ifType: 'zero',
  loMode: 'auto',
  hardwareDcOffset: true,
  hardwareIqCorrection: true
};

describe('Rsp1ControlPlane', () => {
  it('does not resend an unchanged hardware configuration', async () => {
    const sent: Rsp1HardwareControl[] = [];
    const plane = new Rsp1ControlPlane((control) => sent.push(control));

    plane.update(hardware);
    await Promise.resolve();
    plane.update({ ...hardware });
    await Promise.resolve();

    expect(sent).toHaveLength(1);
  });
});
