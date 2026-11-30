import { Rsp1HardwareControl } from '../types';

type SendControl = (control: Rsp1HardwareControl) => void;

function sameHardwareControl(a: Rsp1HardwareControl, b: Rsp1HardwareControl | null): boolean {
  return b !== null
    && a.centerFrequencyHz === b.centerFrequencyHz
    && a.sampleRate === b.sampleRate
    && a.gainReductionDb === b.gainReductionDb
    && a.lnaState === b.lnaState
    && a.agcMode === b.agcMode
    && a.ifType === b.ifType
    && a.loMode === b.loMode
    && a.hardwareDcOffset === b.hardwareDcOffset
    && a.hardwareIqCorrection === b.hardwareIqCorrection
    && a.biasTEnable === b.biasTEnable
    && a.rfNotchEnable === b.rfNotchEnable
    && a.rfDabNotchEnable === b.rfDabNotchEnable;
}

// Hardware control is deliberately isolated from IQ transport and DSP.
// High-rate gestures collapse to the newest complete hardware state.
export class Rsp1ControlPlane {
  private pending: Rsp1HardwareControl | null = null;
  private scheduled = false;
  private lastSent: Rsp1HardwareControl | null = null;

  constructor(private readonly send: SendControl) {}

  update(control: Rsp1HardwareControl): void {
    this.pending = control;
    if (this.scheduled) return;

    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      const next = this.pending;
      this.pending = null;
      if (next && !sameHardwareControl(next, this.lastSent)) {
        this.lastSent = { ...next };
        this.send(next);
      }
    });
  }

  reset(): void {
    this.pending = null;
    this.scheduled = false;
    this.lastSent = null;
  }
}
