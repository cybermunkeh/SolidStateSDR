export interface EspDevice {
  port: string;
  info?: string;
  caps?: string;
  transport?: string;
  version?: string;
  active?: boolean;
  error?: string;
  labTx?: boolean;
  txGainMax?: number;
}

export function discoverEspDevices(signal: AbortSignal): Promise<EspDevice[]> {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (!window.fosphorNative) return Promise.reject(new Error('ESP-SDR discovery requires direct USB in the desktop app.'));
  return window.fosphorNative.discover();
}

export function capabilityStatus(device?: EspDevice): string {
  if (!device) return 'No TX device selected';
  if (device.error) return device.error;
  if (!device.info) return 'Receiver is opening';
  if (device.labTx) return 'Zephyr WinUSB: native TX Lab · manual shielded use only.';
  if (device.caps?.includes('ZEPHYR_WINUSB')) return 'Zephyr WinUSB: firmware has no TX Lab protocol.';
  if (device.info.startsWith('S3SDR-TX ')) return 'TX fork detected. Device-side disconnect shutdown unverified.';
  if (device.info.startsWith('S3SDR ')) return 'ESP-SDR: RX firmware. HF TX unavailable.';
  return 'Unrecognized firmware. HF TX unavailable.';
}
