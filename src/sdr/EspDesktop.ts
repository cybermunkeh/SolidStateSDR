import type { EspDevice } from './EspTxDiscovery';

export interface EspCaptureInfo {
  extended: boolean;
  maxSamples: number;
  sramBytes: number;
  psramBytes: number;
  psramFree: number;
  maxPayloadBytes: number;
  maxBursts: number;
  bufferedBytes: number;
  internalFree: number;
  tx: boolean;
  stagedBytes: number;
  stagedRate: number;
}

export interface EspCaptureOptions {
  port: string;
  mhz: number;
  rate: number;
  samples: number;
  bursts: number;
}

export interface EspCaptureResult {
  file: string;
  bytes: number;
  samples: number;
  adcRateHz: number;
  discontinuities: number;
  copyUs: number;
  segments: Array<{startUs: number | null; endUs: number | null; copyUs: number}>;
  usbTimingIncludesCaptureAndCrc: boolean;
  usbBytesPerSecond: number | null;
}

export interface EspStagingResult {
  bytes: number;
  rate: number;
  crc: string;
  generated: boolean;
  usbBytesPerSecond: number | null;
}

type NativeMessage = string | ArrayBuffer | null;
export interface MonitorRow { sweep: number; channel: number; samples: number; timeMs: number; mean: number; peak: number }

interface DesktopApi {
  send: (id: number, value: string | null) => void;
  onEvent: (callback: (event: {id: number; data: NativeMessage}) => void) => () => void;
  discover: () => Promise<EspDevice[]>;
  ensureRsp1: () => Promise<void>;
  readCaptureInfo: (port: string) => Promise<EspCaptureInfo>;
  capture: (options: EspCaptureOptions) => Promise<EspCaptureResult | null>;
  stage: (options: {port: string; rate: number; samples: number; tone: number; generate: boolean}) => Promise<EspStagingResult | null>;
  transmit: (options: { mode: number; frequencyHz: number; rate: number; duration: number; gain: number;
    stagedOnly: boolean; authorized: boolean }, data: ArrayBuffer) =>
      Promise<{ active: false; stagedBytes?: number; playedStoredSamples?: number }>;
  stopTransmit: () => Promise<void>;
  startMonitor: (channels: number[], interval: number) => Promise<void>;
  stopMonitor: () => Promise<void>;
  onMonitor: (callback: (event: { rows?: MonitorRow[]; done?: boolean; error?: string }) => void) => () => void;
  onCaptureProgress: (callback: (event: {received: number; expected: number}) => void) => () => void;
}

declare global {
  interface Window { fosphorNative?: DesktopApi }
}

export interface ReceiverTransport {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: {data: string | ArrayBuffer}) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
  send(data: string): void;
  close(): void;
}

let nextId = 0;

export class EspDesktopTransport implements ReceiverTransport {
  readyState = 0;
  onopen: ReceiverTransport['onopen'] = null;
  onmessage: ReceiverTransport['onmessage'] = null;
  onerror: ReceiverTransport['onerror'] = null;
  onclose: ReceiverTransport['onclose'] = null;
  private readonly id = ++nextId;
  private readonly unsubscribe: () => void;

  constructor(private readonly api: DesktopApi) {
    this.unsubscribe = api.onEvent(({ id, data }) => {
      if (id !== this.id || this.readyState === 3) return;
      if (data === null) this.finish();
      else this.onmessage?.({ data });
    });
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.();
    });
  }

  send(value: string): void { this.api.send(this.id, value); }

  close(): void {
    if (this.readyState === 3) return;
    this.api.send(this.id, null);
    this.finish();
  }

  private finish(): void {
    this.readyState = 3;
    this.unsubscribe();
    this.onclose?.();
  }
}
