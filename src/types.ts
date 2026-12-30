export type ViewMode = 'split' | 'spectrum' | 'waterfall';
export type FrequencyScale = 'linear' | 'log';
export type WindowFunction = 'hann' | 'hamming' | 'blackman' | 'blackmanHarris' | 'nuttall' | 'flatTop' | 'bartlett' | 'kaiser' | 'tukey' | 'gaussian' | 'cosine' | 'lanczos' | 'welch' | 'rectangular';
export type AudioSourceKind =
  | 'microphone'
  | 'file'
  | 'rsp1'
  | 'esp-sdr'
  | 'sine'
  | 'multitone'
  | 'sweep'
  | 'whiteNoise'
  | 'pinkNoise';

export type PaletteName = 'fosphor' | 'inferno' | 'icefire';
export type DemodulationMode = 'am' | 'nfm' | 'wfm' | 'lsb' | 'usb' | 'cw';
export type Rsp1AgcMode = 'disabled' | '100hz' | '50hz' | '5hz' | 'control';
export type Rsp1IfType = 'zero' | '450' | '1620' | '2048';
export type Rsp1LoMode = 'auto' | '120mhz' | '144mhz' | '168mhz';

export interface Rsp1ConnectionConfig {
  bridgeUrl: string;
  source?: 'esp-sdr';
  esp?: EspSdrControl;
}

export interface EspSdrControl {
  port: string;
  mhz: number;
  sampleRate: number;
  bins: number;
  /** PHY gain table index, not dB. -1 selects hardware AGC. */
  gainIndex: number;
  bandwidthMhz?: number;
  offsetKhz?: number;
  detector?: number;
  dcMode?: number;
  dualMode?: number;
  stride?: number;
  unitsPerFrame?: number;
  telemetry?: boolean;
  durationMs?: number;
  lpfCode?: number;
  mode?: 'spectrum' | 'iq';
  decimation?: number;
  bits?: number;
  shift?: number;
  iqMode?: number;
}

export interface EspSdrEvent {
  kind: string;
  command: string;
  reply: string;
  id?: number;
  payloadHex?: string;
}

export interface Rsp1HardwareControl {
  centerFrequencyHz: number;
  sampleRate: number;
  gainReductionDb: number;
  lnaState?: number;
  agcMode?: Rsp1AgcMode;
  ifType?: Rsp1IfType;
  loMode?: Rsp1LoMode;
  hardwareDcOffset?: boolean;
  hardwareIqCorrection?: boolean;
  biasTEnable?: boolean;
  rfNotchEnable?: boolean;
  rfDabNotchEnable?: boolean;
}

export interface Rsp1DemodulationControl {
  mode: DemodulationMode;
  /** Occupied channel bandwidth. It governs the native IQ channelizer and
   * the browser-side demodulation work rate. */
  bandwidthHz: number;
  offsetHz: number;
  dcRemove: boolean;
}

/**
 * DSP parameters owned by the native RSP1 engine. They are deliberately
 * separate from hardware tuning because a display/DSP update must never cause
 * an SDRplay device restart.
 */
export interface Rsp1DspControl {
  measure?: boolean;
  fftSize: number;
  windowFunction: WindowFunction;
  minDb: number;
  maxDb: number;
  frequencyShiftHz: number;
  demodulation: Rsp1DemodulationControl;
}

export interface Rsp1StartConfig {
  connection: Rsp1ConnectionConfig;
  hardware: Rsp1HardwareControl;
  demodulation: Rsp1DemodulationControl;
  dsp: Rsp1DspControl;
}

export interface CursorInfo {
  xNorm: number | null;
  frequencyHz: number | null;
  levelDb: number | null;
}
