import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { AudioEngine } from './audio/AudioEngine';
const NearField = lazy(() => import('./components/NearField'));
const EmiComparison = lazy(() => import('./emi/EmiComparison'));
import { Rsp1Source } from './sdr/Rsp1Source';
import { ESP_DEFAULT, ESP_ZEPHYR_DEFAULT, ESP_ZEPHYR_RATES, espDisplayRate, espCenterHz, normalizeEspSdr } from './sdr/EspSdrCapabilities';
import { EspSdrSettings } from './components/EspSdrSettings';
import { EspHighSpeedCapture } from './components/EspHighSpeedCapture';
import { DEFAULT_DEMODULATION_BANDWIDTH_HZ } from './audio/Rsp1Demodulation';
import { SpectrogramCanvas } from './components/SpectrogramCanvas';
import { BleDecoder } from './components/BleDecoder';
import { BleLive, BLE_BURST_COMMAND } from './components/BleLive';
const ChannelMonitor = lazy(() => import('./components/ChannelMonitor'));
import { zoomFrequencyRange } from './utils/frequencyZoom';
import { StatsBar } from './components/StatsBar';
import { SpectrumAnalyzer } from './dsp/SpectrumAnalyzer';
import { SpectrumWorkerClient } from './dsp/SpectrumWorkerClient';
import { deriveRsp1LoOffsetHz } from './sdr/Rsp1Tuning';
import { availableRsp1LnaStates, normalizeRsp1FrontEnd } from './sdr/Rsp1Capabilities';
import { deriveWaterfallTimebase, SampleTimebase, WATERFALL_DISPLAY_LINES_PER_SECOND } from './dsp/SampleTimebase';
import { deriveWaterfallGeometry } from './dsp/WaterfallGeometry';
import { useAnimationLoop } from './hooks/useAnimationLoop';
import { SpectrogramRenderer } from './rendering/webgl/types';
import {
  AudioSourceKind,
  EspSdrControl,
  EspSdrEvent,
  FrequencyScale,
  PaletteName,
  DemodulationMode,
  Rsp1AgcMode,
  Rsp1DemodulationControl,
  Rsp1DspControl,
  Rsp1HardwareControl,
  Rsp1IfType,
  Rsp1LoMode,
  ViewMode,
  WindowFunction
} from './types';
import { frequencyToBinIndex } from './utils/frequencyScale';
import { buildPaletteTexture } from './utils/palette';

// High-resolution default for SDR waterfall detail (~122 Hz/bin at 2 MS/s).
import {profiles, audioLevels, dominantBin, type Channel, type Profile} from './audio/Measurement';

const browser = !window.fosphorNative;
const localBackend = !browser || ['localhost','127.0.0.1'].includes(location.hostname);
const INITIAL_FFT_SIZE = 16384;
const RSP1_MIN_FREQUENCY_HZ = 10_000;
const RSP1_MAX_FREQUENCY_HZ = 2_000_000_000;
const HEADER_SWEEP_HZ_PER_PIXEL = 100_000;
const HEADER_WHEEL_STEP_HZ = 10_000;
const HEADER_WHEEL_DELTA = 40;
const FIXED_SMOOTHING = 0.01;
const RSP1_BRIDGE_URL = 'ws://127.0.0.1:8765';
const TxLabPanel = lazy(() => import('./components/TxLabPanel'));
const DEMODULATION_BANDWIDTH_OPTIONS: Record<DemodulationMode, readonly number[]> = {
  am: [3_000, 6_000, 10_000, 12_000],
  nfm: [6_000, 12_500, 25_000],
  wfm: [100_000, 150_000, 180_000],
  lsb: [1_800, 2_400, 3_000],
  usb: [1_800, 2_400, 3_000],
  cw: [200, 500, 800]
};
const QUICK_DEMODULATION_MODES: Array<{ value: DemodulationMode; label: string }> = [
  { value: 'am', label: 'AM' }, { value: 'nfm', label: 'NFM' }, { value: 'wfm', label: 'WFM' },
  { value: 'usb', label: 'USB' }, { value: 'lsb', label: 'LSB' }, { value: 'cw', label: 'CW' }
];
const QUICK_TUNING_STEPS = [1_000, 10_000, 100_000] as const;
const GAIN_REDUCTION_OPTIONS = [20, 25, 30, 35, 40, 45, 50, 55, 59] as const;
const RSP1_AGC_RESPONSE_OPTIONS: Array<{ value: Exclude<Rsp1AgcMode, 'disabled'>; label: string }> = [
  { value: '5hz', label: 'AGC slow · 5 Hz' },
  { value: '50hz', label: 'AGC medium · 50 Hz' },
  { value: '100hz', label: 'AGC fast · 100 Hz' },
  { value: 'control', label: 'AGC controlled' }
];
const RSP1_IF_OPTIONS: Array<{ value: Rsp1IfType; label: string }> = [
  { value: 'zero', label: 'Zero IF' },
  { value: '450', label: '450 kHz IF' },
  { value: '1620', label: '1.620 MHz IF' },
  { value: '2048', label: '2.048 MHz IF' }
];
const RSP1_LO_OPTIONS: Array<{ value: Rsp1LoMode; label: string }> = [
  { value: 'auto', label: 'Automatic LO' },
  { value: '120mhz', label: '120 MHz LO' },
  { value: '144mhz', label: '144 MHz LO' },
  { value: '168mhz', label: '168 MHz LO' }
];
// 32,768 is the safe ceiling shared with the Web Audio fallback.  The RSP1
// path uses the same list so switching sources never leaves an invalid FFT
// selected.
const FFT_OPTIONS = [1024, 2048, 4096, 8192, 16384, 32768] as const;
const WINDOW_OPTIONS: Array<{ value: WindowFunction; label: string }> = [
  { value: 'hann', label: 'Hann' },
  { value: 'hamming', label: 'Hamming' },
  { value: 'blackman', label: 'Blackman' },
  { value: 'blackmanHarris', label: 'Blackman-Harris' },
  { value: 'nuttall', label: 'Nuttall' },
  { value: 'flatTop', label: 'Flat-top' },
  { value: 'bartlett', label: 'Bartlett' },
  { value: 'kaiser', label: 'Kaiser' },
  { value: 'tukey', label: 'Tukey' },
  { value: 'gaussian', label: 'Gaussian' },
  { value: 'cosine', label: 'Cosine' },
  { value: 'lanczos', label: 'Lanczos' },
  { value: 'welch', label: 'Welch' },
  { value: 'rectangular', label: 'Rectangular' }
];
const SAMPLE_RATE_OPTIONS = [
  { value: 31_250, label: '31.25 kS/s' }, { value: 62_500, label: '62.5 kS/s' }, { value: 125_000, label: '125 kS/s' },
  { value: 250_000, label: '250 kS/s' }, { value: 500_000, label: '500 kS/s' }, { value: 1_000_000, label: '1 MS/s' },
  { value: 2_000_000, label: '2 MS/s' }, { value: 3_000_000, label: '3 MS/s' }, { value: 4_000_000, label: '4 MS/s' },
  { value: 5_000_000, label: '5 MS/s' }, { value: 6_000_000, label: '6 MS/s' }, { value: 7_000_000, label: '7 MS/s' },
  { value: 8_000_000, label: '8 MS/s' }, { value: 9_000_000, label: '9 MS/s' }, { value: 10_000_000, label: '10 MS/s' }
] as const;
const PALETTE_OPTIONS: Array<{ value: PaletteName; label: string }> = [
  { value: 'fosphor', label: 'Fosphor' },
  { value: 'inferno', label: 'Inferno' },
  { value: 'icefire', label: 'Icefire' }
];
const RSP1_LEVEL_PRESETS = [
  { label: 'Weak', minDb: -120, maxDb: -50 },
  { label: 'Normal', minDb: -100, maxDb: -25 },
  { label: 'Strong', minDb: -80, maxDb: -10 }
] as const;

function selectedLevelPreset(minDb: number, maxDb: number): string {
  return RSP1_LEVEL_PRESETS.find((preset) => preset.minDb === minDb && preset.maxDb === maxDb)?.label ?? 'Custom';
}

function formatBandwidth(bandwidthHz: number): string {
  return bandwidthHz >= 1_000
    ? `${(bandwidthHz / 1_000).toLocaleString('en-US', { maximumFractionDigits: 1 })} kHz`
    : `${bandwidthHz} Hz`;
}

function formatCenterFrequency(frequencyHz: number): string {
  const megahertz = Math.floor(frequencyHz / 1_000_000);
  const fractionalHz = Math.round(frequencyHz % 1_000_000).toString().padStart(6, '0');
  return `${megahertz.toLocaleString('en-US')}.${fractionalHz.slice(0, 3)} ${fractionalHz.slice(3)} MHz`;
}

function formatEditableFrequency(frequencyHz: number): string {
  return (frequencyHz / 1_000_000).toFixed(6).replace(/\.?0+$/, '');
}

function parseFrequencyInput(value: string): number | null {
  const rawValue = value.trim().toLowerCase().replace(/\s+/g, '');
  const hasDecimalSeparator = rawValue.includes('.') || rawValue.includes(',');
  const normalized = rawValue.replace(',', '.');
  const match = normalized.match(/^(\d+(?:\.\d+)?)(ghz|g|mhz|m|khz|k|hz)?$/);
  if (!match) return null;

  const numericValue = Number(match[1]);
  if (!Number.isFinite(numericValue)) return null;

  const unit = match[2];
  const multiplier = unit === 'ghz' || unit === 'g'
    ? 1_000_000_000
    : unit === 'mhz' || unit === 'm'
      ? 1_000_000
    : unit === 'khz' || unit === 'k'
      ? 1_000
        : !unit && (hasDecimalSeparator || numericValue < 1_000)
          ? 1_000_000
          : !unit && numericValue <= 2_000_000
            ? 1_000
            : 1;
  return Math.round(numericValue * multiplier);
}

function FrequencyDigitScroller({ frequencyHz, onTuneDelta, compact = false }: {
  frequencyHz: number;
  onTuneDelta: (deltaHz: number) => void;
  compact?: boolean;
}): JSX.Element {
  const mhzDigits = Math.floor(frequencyHz / 1_000_000).toString();
  const khzDigits = Math.floor((frequencyHz % 1_000_000) / 1_000).toString().padStart(3, '0');
  const hzDigits = Math.floor(frequencyHz % 1_000).toString().padStart(3, '0');
  const groups = [
    { digits: mhzDigits, unit: 1_000_000 },
    { digits: khzDigits, unit: 1_000 },
    { digits: hzDigits, unit: 1 }
  ];

  const adjust = (event: React.WheelEvent<HTMLSpanElement>, stepHz: number): void => {
    event.preventDefault();
    event.stopPropagation();
    if (event.deltaY !== 0) onTuneDelta(event.deltaY > 0 ? -stepHz : stepHz);
  };

  return (
    <span className={`frequency-digit-scroller ${compact ? 'compact' : ''}`} aria-label="Scroll individual frequency digits to tune">
      {groups.map((group, groupIndex) => (
        <span className="frequency-digit-group" key={group.unit}>
          {group.digits.split('').map((digit, index) => {
            const stepHz = group.unit * 10 ** (group.digits.length - index - 1);
            return (
              <span
                className="frequency-digit"
                key={`${group.unit}-${index}`}
                role="spinbutton"
                tabIndex={0}
                aria-label={`Tune ${stepHz} Hz digit`}
                aria-valuenow={Number(digit)}
                aria-valuemin={0}
                aria-valuemax={9}
                onWheel={(event) => adjust(event, stepHz)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                    event.preventDefault();
                    onTuneDelta(event.key === 'ArrowUp' ? stepHz : -stepHz);
                  }
                }}
              >{digit}</span>
            );
          })}
          {groupIndex < groups.length - 1 && <span className="frequency-digit-separator">.</span>}
        </span>
      ))}
      <span className="frequency-digit-unit"> MHz</span>
    </span>
  );
}

export default function App(): JSX.Element {
  // The primary workflow is a receiver; opening the device still requires Start.
  const [source, setSource] = useState<AudioSourceKind>(browser ? 'microphone' : 'rsp1');
  const [txOpen, setTxOpen] = useState(false);
  const [monitorOpen, setMonitorOpen] = useState(false);
  const [emiOpen,setEmiOpen]=useState(false);
  const [probeOpen, setProbeOpen] = useState(false);
  const probeFeed = useRef<((bins: Float32Array, sample: number, gainDb?: number) => void) | null>(null);
  const [txMounted, setTxMounted] = useState(false);
  const receiverShell = useRef<HTMLDivElement>(null);
  const txTab = useRef<HTMLButtonElement>(null);
  const espSourceRef = useRef<Rsp1Source | null>(null);
  const [espControl, setEspControl] = useState<EspSdrControl>(ESP_ZEPHYR_DEFAULT);
  const [espDevice, setEspDevice] = useState<Record<string, string>>({});
  const [espTelemetry, setEspTelemetry] = useState<Record<string, string>>({});
  const patchEsp = useCallback((patch: Partial<EspSdrControl>) => setEspControl(c => normalizeEspSdr({ ...c, ...patch })), []);
  const onEspEvent = useCallback((event: EspSdrEvent) => {
    if (event.kind === 'device') setEspDevice(c => ({ ...c, [event.command]: event.reply }));
    if (event.kind === 'applied' && event.command === 'E') setEspDevice(c => ({ ...c, appliedTune: event.reply }));
    if (event.kind === 'telemetry') setEspTelemetry(c => ({ ...c, [event.command]: event.reply }));
  }, []);
  const [starting, setStarting] = useState(false);
  const espIq = source === 'esp-sdr' && espControl.mode === 'iq';
  const espZephyr = espControl.port === 'WINUSB';
  const [selectedFile, setFile] = useState<File | null>(null);
  const audioSource = source !== 'esp-sdr' && source !== 'rsp1';
  const externalAudio = source==='microphone'||source==='file';
  const [profile,setProfile]=useState<Profile>('general');
  const [channel,setChannel]=useState<Channel>('mix');
  const [meterMs,setMeterMs]=useState(125);
  const [removeDc,setRemoveDc]=useState(true);
  const [trackInfo,setTrackInfo]=useState<MediaTrackSettings>();
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [processing, setProcessing] = useState('');
  const meterText = useRef<HTMLOutputElement>(null);
  const refreshInputs = useCallback(async () => {
    const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []);
    setInputs(devices?.filter(d => d.kind === 'audioinput' && d.deviceId) ?? []);
  }, []);
  useEffect(() => {
    if (source !== 'microphone') return;
    void refreshInputs();
    navigator.mediaDevices?.addEventListener('devicechange', refreshInputs);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refreshInputs);
  }, [source, refreshInputs]);
  const [rsp1Hardware, setRsp1Hardware] = useState<Rsp1HardwareControl>({
    centerFrequencyHz: 100_000_000,
    sampleRate: 2_000_000,
    // Gain reduction is attenuation.  A live 100 MHz capture established
    // 45 dB as the usable operating point: 59 dB hid the FM carriers, while
    // 20 dB saturated the waterfall noise floor.
    gainReductionDb: 45,
    lnaState: 0,
    agcMode: 'disabled',
    ifType: 'zero',
    loMode: 'auto',
    hardwareDcOffset: true,
    hardwareIqCorrection: true,
    biasTEnable: false,
    rfNotchEnable: false,
    rfDabNotchEnable: false
  });
  const [rsp1Demodulation, setRsp1Demodulation] = useState<Rsp1DemodulationControl>({
    mode: 'wfm',
    bandwidthHz: DEFAULT_DEMODULATION_BANDWIDTH_HZ.wfm,
    offsetHz: 0,
    dcRemove: false
  });
  const [espDemodulation, setEspDemodulation] = useState<Rsp1DemodulationControl>({
    mode: 'nfm', bandwidthHz: DEFAULT_DEMODULATION_BANDWIDTH_HZ.nfm, offsetHz: 0, dcRemove: false
  });
  const [espWindow, setEspWindow] = useState<WindowFunction>('hann');
  const [rsp1HardwareVersion, setRsp1HardwareVersion] = useState(0);

  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [freeze, setFreeze] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [discovering,setDiscovering] = useState(false);
  async function discoverInputs(){
    setDiscovering(true);
    setError(null);
    try {
      if(!navigator.mediaDevices?.getUserMedia) throw Error('Audio input requires HTTPS or localhost.');
      const access=await navigator.mediaDevices.getUserMedia({audio:true});
      try { await refreshInputs(); }
      finally { access.getTracks().forEach(track=>track.stop()); }
    } catch(e) {
      setError(e instanceof Error ? e.message : 'Cannot list audio inputs.');
    } finally { setDiscovering(false); }
  }

  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [frequencyScale, setFrequencyScale] = useState<FrequencyScale>('linear');
  const [zoomRange, setZoomRange] = useState<[number, number]>([0, 1]);
  // Start at the minimum split so the waterfall receives maximum vertical room.
  const [spectrumSplitRatio, setSpectrumSplitRatio] = useState(browser ? 0.36 : 0.14);

  const [fftSize, setFftSize] = useState(browser ? 8192 : INITIAL_FFT_SIZE);
  const [windowFunction, setWindowFunction] = useState<WindowFunction>('hann');

  const [minDb, setMinDb] = useState(-100);
  const [maxDb, setMaxDb] = useState(browser ? 0 : -25);
  const gain = 1;
  const [audioVolume, setAudioVolume] = useState(0.8);
  const [audioMuted, setAudioMuted] = useState(false);
  const [squelchDb, setSquelchDb] = useState(-120);
  const persistence = 1;
  const [waterfallBlackPoint, setWaterfallBlackPoint] = useState(0.02);
  const [waterfallWhitePoint, setWaterfallWhitePoint] = useState(0.9);
  const [waterfallGamma, setWaterfallGamma] = useState(0.78);
  const [waterfall3d, setWaterfall3d] = useState(false);
  const [waterfall3dHeightScale, setWaterfall3dHeightScale] = useState(1);
  const [waterfall3dTimeScale, setWaterfall3dTimeScale] = useState(1);
  const [droppedWaterfallLines, setDroppedWaterfallLines] = useState(0);

  const [palette, setPalette] = useState<PaletteName>('fosphor');
  const [peakHold, setPeakHold] = useState(true);

  const [sampleRate, setSampleRate] = useState(0);
  const [fps, setFps] = useState(0);
  const [cursorFrequency, setCursorFrequency] = useState<number | null>(null);
  const [cursorLevel, setCursorLevel] = useState<number | null>(null);
  const [rendererLabel, setRendererLabel] = useState('Init');
  const [error, setError] = useState<string | null>(null);
  const [sweeping, setSweeping] = useState(false);
  const [waterfallSweepHeld, setWaterfallSweepHeld] = useState(false);
  const [quickTuningStepHz, setQuickTuningStepHz] = useState<number>(10_000);
  const [frequencyEditing, setFrequencyEditing] = useState(false);
  const [frequencyDraft, setFrequencyDraft] = useState('');
  const [frequencyEditError, setFrequencyEditError] = useState<string | null>(null);

  function applyAudioProfile(key:Profile) {
    const p=profiles[key];
    setProfile(key); setMeterMs(p.rms); setRemoveDc(true);
    setFftSize(p.fft); setWindowFunction(p.window);
    setMinDb(p.floor); setMaxDb(0); setPeakHold(p.hold);
    setViewMode('split'); setWaterfall3d(false); setFreeze(false);
    setSpectrumSplitRatio(0.36); setFrequencyScale('linear');
    setZoomRange([0, p.limit && running ? Math.min(1,2*p.limit/sampleRate) : 1]);
    setWaterfallBlackPoint(0);setWaterfallWhitePoint(1);setWaterfallGamma(1);
    analyzerRef.current.clearState();
    rendererRef.current?.clearWaterfall();
  }

  const effectiveSampleRate = source === 'esp-sdr' ? espDisplayRate(espControl) : source === 'rsp1' ? rsp1Hardware.sampleRate : Math.max(1, sampleRate);
  const availableLnaStates = useMemo(
    () => availableRsp1LnaStates(rsp1HardwareVersion, rsp1Hardware.centerFrequencyHz),
    [rsp1HardwareVersion, rsp1Hardware.centerFrequencyHz]
  );
  const agcEnabled = (rsp1Hardware.agcMode ?? 'disabled') !== 'disabled';
  const displayBinCount = source === 'esp-sdr' ? espControl.bins : source === 'rsp1' ? fftSize : Math.floor(fftSize / 2) + 1;
  const rsp1LoOffsetHz = source === 'rsp1' ? deriveRsp1LoOffsetHz(rsp1Hardware) : 0;
  const waterfallTimebase = useMemo(
    () => deriveWaterfallTimebase(effectiveSampleRate, fftSize),
    [effectiveSampleRate, fftSize]
  );
  const waterfallLinesPerSecond = waterfallTimebase.linesPerSecond;
  const paletteData = useMemo(() => buildPaletteTexture(palette), [palette]);
  const rsp1DspControl = useMemo<Rsp1DspControl>(() => ({
    measure: probeOpen && source === 'rsp1' && !agcEnabled,
    fftSize,
    windowFunction,
    minDb,
    maxDb,
    frequencyShiftHz: rsp1LoOffsetHz,
    demodulation: rsp1Demodulation
  }), [probeOpen, source, agcEnabled, fftSize, maxDb, minDb, rsp1Demodulation, rsp1LoOffsetHz, windowFunction]);
  const espDspControl = useMemo<Rsp1DspControl>(() => ({
    fftSize: espControl.bins,
    minDb,
    maxDb,
    frequencyShiftHz: 0,
    windowFunction: espWindow,
    demodulation: espDemodulation
  }), [espControl.bins, espDemodulation, espWindow, maxDb, minDb]);
  const activeDemodulation = espIq ? espDemodulation : rsp1Demodulation;
  const setActiveDemodulation = espIq ? setEspDemodulation : setRsp1Demodulation;

  const audioEngineRef = useRef<AudioEngine | null>(null);
  const rendererRef = useRef<SpectrogramRenderer | null>(null);
  const latestNormalizedRef = useRef<Float32Array | Uint8Array | null>(null);
  const spectrumWorkerRef = useRef<SpectrumWorkerClient | null>(null);
  const workerRenderStateRef = useRef({ freeze, waterfallSweepHeld, peakHold });
  const sweepActiveRef = useRef(false);
  const sweepAnchorRef = useRef<{ clientX: number; centerFrequencyHz: number } | null>(null);
  const headerWheelDeltaRef = useRef(0);
  const frequencyInputRef = useRef<HTMLInputElement | null>(null);
  const dspScheduleRef = useRef({ lastFallbackAnalysisAt: 0, renderDirty: true });
  const sampleTimebaseRef = useRef(new SampleTimebase({
    sampleRate: rsp1Hardware.sampleRate,
    fftSize: INITIAL_FFT_SIZE,
    linesPerSecond: WATERFALL_DISPLAY_LINES_PER_SECOND
  }));
  const pendingCenterFrequencyRef = useRef<number | null>(null);
  const centerFrequencyRafRef = useRef<number | null>(null);
  const waterfallRfContextRef = useRef<string | null>(null);
  const waterfall3dCameraRef = useRef({ yaw: 0, pitch: 0.62, zoom: 1.34, panX: 0, heightScale: 1, timeScale: 1 });

  const fpsMeterRef = useRef({
    lastTime: 0,
    frames: 0
  });

  const analyzerRef = useRef(
    new SpectrumAnalyzer({
      fftSize: INITIAL_FFT_SIZE,
      sampleRate: rsp1Hardware.sampleRate,
      windowFunction: 'hann',
      smoothing: FIXED_SMOOTHING,
      minDb: -100,
      maxDb: -25,
      gain: 1,
      peakHold: true,
      dcRemove: false,
      frequencyShiftHz: deriveRsp1LoOffsetHz(rsp1Hardware),
      peakDecayPerFrame: 0.003
    })
  );

  workerRenderStateRef.current = { freeze, waterfallSweepHeld, peakHold };

  useEffect(() => {
    const engine = new AudioEngine();
    engine.setRsp1DisconnectHandler((message) => {
      setRunning(false);
      setPaused(false);
      setError(message);
    });
    audioEngineRef.current = engine;

    return () => {
      void engine.destroy();
      engine.setRsp1DisconnectHandler(null);
      audioEngineRef.current = null;
    };
  }, []);

  useEffect(() => {
    const worker = new SpectrumWorkerClient((analyzed) => {
      const renderer = rendererRef.current;
      if (!renderer) return;
      latestNormalizedRef.current = analyzed.normalized;
      const renderState = workerRenderStateRef.current;
      renderer.updateSpectrum(analyzed.normalized, renderState.peakHold ? analyzed.peakNormalized : null);
      if (!renderState.freeze && !renderState.waterfallSweepHeld) {
        renderer.advanceWaterfallRows(analyzed.metadata.gapRowsBefore);
        renderer.appendWaterfallRow(analyzed.normalized, {
          endSample: analyzed.metadata.endSample,
          sampleRate: analyzed.metadata.sampleRate
        });
      }
      dspScheduleRef.current.renderDirty = true;
    });
    spectrumWorkerRef.current = worker;
    return () => {
      worker.dispose();
      spectrumWorkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    analyzerRef.current.updateConfig({
      fftSize,
      sampleRate: effectiveSampleRate,
      windowFunction: espIq ? espWindow : windowFunction,
      smoothing: FIXED_SMOOTHING,
      minDb,
      maxDb,
      gain: 1,
      peakHold,
      dcRemove: espIq ? espDemodulation.dcRemove : rsp1Demodulation.dcRemove,
      frequencyShiftHz: rsp1LoOffsetHz
    });
    spectrumWorkerRef.current?.updateConfig({
      fftSize,
      sampleRate: effectiveSampleRate,
      windowFunction: espIq ? espWindow : windowFunction,
      smoothing: FIXED_SMOOTHING,
      minDb,
      maxDb,
      gain: 1,
      peakHold,
      dcRemove: espIq ? espDemodulation.dcRemove : rsp1Demodulation.dcRemove,
      frequencyShiftHz: rsp1LoOffsetHz,
      peakDecayPerFrame: 0.003
    });
  }, [espIq, espWindow, espDemodulation.dcRemove, effectiveSampleRate, fftSize, windowFunction, minDb, maxDb, peakHold, rsp1Demodulation.dcRemove, rsp1LoOffsetHz]);

  // Waterfall rows are rendered in the current RF coordinate system.  Keeping
  // rows after an LO or rate change falsely draws stationary signals as if they
  // had swept across the band.  The renderer has no per-row RF metadata, so
  // clearing at this boundary is the only honest representation.
  useEffect(() => {
    if (source !== 'rsp1') {
      waterfallRfContextRef.current = null;
      return;
    }

    const nextContext = `${rsp1Hardware.centerFrequencyHz}:${rsp1Hardware.sampleRate}:${rsp1Hardware.gainReductionDb}:${rsp1LoOffsetHz}`;
    const previousContext = waterfallRfContextRef.current;
    waterfallRfContextRef.current = nextContext;
    if (previousContext !== null && previousContext !== nextContext) {
      rendererRef.current?.clearWaterfall();
      latestNormalizedRef.current = null;
      setCursorFrequency(null);
      setCursorLevel(null);
    }
  }, [source, rsp1Hardware.centerFrequencyHz, rsp1Hardware.sampleRate, rsp1Hardware.gainReductionDb, rsp1LoOffsetHz]);

  useEffect(() => {
    if (!frequencyEditing) return;
    frequencyInputRef.current?.focus();
    frequencyInputRef.current?.select();
  }, [frequencyEditing]);

  useEffect(() => {
    if (!running || source !== 'rsp1') return;
    audioEngineRef.current?.updateRsp1HardwareControl(rsp1Hardware);
    setSampleRate(rsp1Hardware.sampleRate);
  }, [rsp1Hardware, running, source]);

  useEffect(() => {
    setRsp1Hardware((control) => {
      const normalized = normalizeRsp1FrontEnd(control, rsp1HardwareVersion);
      return normalized.gainReductionDb === control.gainReductionDb && normalized.lnaState === control.lnaState ? control : normalized;
    });
  }, [rsp1HardwareVersion, rsp1Hardware.centerFrequencyHz]);

  useEffect(() => {
    if (!running || source !== 'rsp1') return;
    audioEngineRef.current?.updateRsp1Demodulation(rsp1Demodulation);
  }, [rsp1Demodulation, running, source]);

  useEffect(() => {
    if (!running || source !== 'rsp1') return;
    audioEngineRef.current?.updateRsp1DspControl(rsp1DspControl);
  }, [rsp1DspControl, running, source]);

  useEffect(() => {
    audioEngineRef.current?.setRsp1AudioVolume(audioMuted ? 0 : audioVolume);
  }, [audioMuted, audioVolume]);

  useEffect(() => {
    audioEngineRef.current?.setRsp1SquelchDb(squelchDb);
  }, [squelchDb]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) {
      return;
    }

    renderer.setGeometry(fftSize, displayBinCount);
    renderer.setWaterfallLineRate(waterfallLinesPerSecond);
    renderer.clearWaterfall();
    analyzerRef.current.clearState();
    spectrumWorkerRef.current?.reset();
    sampleTimebaseRef.current = new SampleTimebase({ sampleRate: effectiveSampleRate, fftSize, linesPerSecond: waterfallLinesPerSecond });
    setDroppedWaterfallLines(0);
  }, [displayBinCount, effectiveSampleRate, fftSize, waterfallLinesPerSecond]);

  useEffect(() => {
    rendererRef.current?.setPalette(paletteData);
  }, [paletteData]);

  const handleRendererReady = useCallback((renderer: SpectrogramRenderer | null): void => {
    rendererRef.current = renderer;

    if (!renderer) {
      setRendererLabel('Disconnected');
      return;
    }

    setRendererLabel(renderer.isWebGL ? 'WebGL2' : 'Canvas2D Fallback');
    renderer.setGeometry(fftSize, displayBinCount);
    renderer.setWaterfallLineRate(waterfallLinesPerSecond);
    renderer.setPalette(paletteData);
    renderer.clearWaterfall();
  }, [displayBinCount, fftSize, paletteData, waterfallLinesPerSecond]);

  const handleStart = useCallback(async (): Promise<void> => {
    const engine = audioEngineRef.current;
    if (!engine) {
      return;
    }

    setError(null);

    try {
      setStarting(true);
      if (source === 'esp-sdr') {
        await engine.stop();
        await espSourceRef.current?.disconnect();
        const esp = new Rsp1Source(() => { setRunning(false); setError('ESP-SDR connection closed.'); });
        esp.onEspEvent = onEspEvent;
        espSourceRef.current = esp;
        await esp.connect({ bridgeUrl: RSP1_BRIDGE_URL, source: 'esp-sdr', esp: espControl },
          { ...rsp1Hardware, centerFrequencyHz: espCenterHz(espControl), sampleRate: espDisplayRate(espControl) },
          espDspControl);
        if (espControl.mode === 'iq') await engine.attachEspAudio(esp, espDisplayRate(espControl), espDspControl.demodulation);
        engine.setRsp1AudioVolume(audioMuted ? 0 : audioVolume); engine.setRsp1SquelchDb(squelchDb);
        setSampleRate(espDisplayRate(espControl));
        setRunning(true); setPaused(false);
        return;
      }
      if (source === 'file' && !selectedFile) {
        throw new Error('Select a local audio file before starting.');
      }

      await engine.start(source, selectedFile, source === 'rsp1' ? {
        connection: { bridgeUrl: RSP1_BRIDGE_URL },
        hardware: rsp1Hardware,
        demodulation: rsp1Demodulation,
        dsp: rsp1DspControl
      } : undefined, deviceId, externalAudio ? channel : 'mix');
      if (source === 'microphone') {
        void refreshInputs();
        const s = engine.inputSettings();
        setTrackInfo(s);
        setProcessing([s?.autoGainControl && 'AGC', s?.noiseSuppression && 'Noise suppression', s?.echoCancellation && 'Echo cancellation'].filter(Boolean).join(' · '));
      }
      if (audioSource) {
        const limit=profiles[profile].limit;
        setZoomRange([0,limit?Math.min(1,2*limit/engine.getSampleRate()):1]);
        rendererRef.current?.clearWaterfall();
        analyzerRef.current.clearState();
      }
      engine.setInputGain(gain);
      engine.setRsp1AudioVolume(audioMuted ? 0 : audioVolume);
      engine.setRsp1SquelchDb(squelchDb);
      setSampleRate(engine.getSampleRate());
      setRsp1HardwareVersion(engine.getRsp1HardwareVersion());
      setRunning(true);
      setPaused(false);
    } catch (caught) {
      await engine.stop();
      const message = caught instanceof Error ? caught.message : 'Failed to start audio source.';
      setError(message);
      await espSourceRef.current?.disconnect();
      espSourceRef.current = null;
    } finally {
      setStarting(false);
    }
  }, [externalAudio, channel, profile, deviceId, refreshInputs, audioSource, audioMuted, audioVolume, espControl, espDspControl, gain, onEspEvent, rsp1Demodulation, rsp1DspControl, rsp1Hardware, selectedFile, source, squelchDb]);

  useEffect(() => {
    if (!running || source !== 'esp-sdr') return;
    espSourceRef.current?.updateEspControl(espControl, espDspControl);
    setSampleRate(espDisplayRate(espControl));
    setFftSize(espControl.bins);
    if (espControl.mode === 'iq') audioEngineRef.current?.updateRsp1Demodulation(espDspControl.demodulation);
    rendererRef.current?.clearWaterfall();
    latestNormalizedRef.current = null;
  }, [espControl, espDspControl, running, source]);

  useEffect(() => () => { void espSourceRef.current?.disconnect(); }, []);
  useEffect(() => { if (source === 'esp-sdr') setFftSize(espControl.bins); }, [source, espControl.bins]);
  useEffect(() => {
    if (!espIq) return;
    setEspDemodulation(c => {
      const mode = c.mode === 'wfm' && effectiveSampleRate < 200000 ? 'nfm' : c.mode;
      const bandwidthHz = Math.min(mode === c.mode ? c.bandwidthHz : DEFAULT_DEMODULATION_BANDWIDTH_HZ[mode], Math.floor(effectiveSampleRate * 0.8));
      return mode === c.mode && bandwidthHz === c.bandwidthHz ? c : { ...c, mode, bandwidthHz };
    });
  }, [espIq, effectiveSampleRate]);

  const handleStop = useCallback(async (): Promise<void> => {
    const engine = audioEngineRef.current;
    if (!engine) {
      return;
    }

    try {
      await espSourceRef.current?.disconnect();
      espSourceRef.current = null;
      await engine.stop();
    } finally {
      setRunning(false);
      setPaused(false);
      setFreeze(false);
      setRsp1HardwareVersion(0);
    }
  }, []);

  const handleCursorXNormChange = useCallback(
    (xNorm: number | null): void => {
      if (xNorm === null || sampleRate <= 0) {
        setCursorFrequency(null);
        setCursorLevel(null);
        return;
      }

      const nyquist = sampleRate * 0.5;
      const frequency = source === 'rsp1' || source === 'esp-sdr'
        ? (source === 'esp-sdr' ? espCenterHz(espControl) : rsp1Hardware.centerFrequencyHz) - nyquist + xNorm * sampleRate
        : xNorm * nyquist;
      const binIndex = source === 'rsp1' || source === 'esp-sdr'
        ? Math.min(displayBinCount - 1, Math.max(0, Math.round(xNorm * (displayBinCount - 1))))
        : frequencyToBinIndex(frequency, sampleRate, displayBinCount);
      const normalized = latestNormalizedRef.current?.[binIndex];
      const normalizedValue = normalized === undefined
        ? undefined
        : latestNormalizedRef.current instanceof Uint8Array
          ? normalized / 255
          : normalized;
      const level = normalizedValue === undefined ? null : minDb + normalizedValue * (maxDb - minDb);

      setCursorFrequency(frequency);
      setCursorLevel(level ?? null);
    },
    [displayBinCount, espControl, frequencyScale, maxDb, minDb, rsp1Hardware.centerFrequencyHz, sampleRate, source]
  );

  useAnimationLoop((time) => {
    const renderer = rendererRef.current;
    const engine = audioEngineRef.current;

    if (renderer) {
      if (running && !paused && engine) {
        const schedule = dspScheduleRef.current;
        if (source === 'rsp1' || source === 'esp-sdr') {
          if ((source === 'esp-sdr' && !browser) || engine.hasNativeRsp1Dsp()) {
            const nativeFrames = source === 'esp-sdr' ? espSourceRef.current?.takeNativeSpectrumFrames() ?? [] : engine.takeNativeRsp1SpectrumFrames();
            for (const frame of nativeFrames) {
              // A just-changed FFT size may race one old output frame. Do not
              // stretch that frame into the new GL geometry.
              if (frame.fftSize !== displayBinCount || (source === 'esp-sdr' && frame.sampleRate !== espDisplayRate(espControl))) continue;
              if (source === 'rsp1' && frame.sampleRate === effectiveSampleRate && frame.power)
                probeFeed.current?.(frame.power, frame.endSample, engine.getRsp1GainDb());
              latestNormalizedRef.current = frame.normalized;
              renderer.updateSpectrumBytes(frame.normalized, peakHold ? frame.peaks : null);
              if (!freeze && !waterfallSweepHeld) {
                if (frame.gapRowsBefore > 0) {
                  renderer.advanceWaterfallRows(frame.gapRowsBefore);
                  setDroppedWaterfallLines((value) => value + frame.gapRowsBefore);
                }
                renderer.appendWaterfallRowBytes(frame.normalized, {
                  endSample: frame.endSample,
                  sampleRate: frame.sampleRate
                });
              }
              schedule.renderDirty = true;
            }
          } else {
            const usb = source === 'esp-sdr' ? espSourceRef.current : null;
            const sampleWindow = usb ? usb.getSampleWindow() : engine.getIqSampleWindow();
            const worker = spectrumWorkerRef.current;
            const availableSlots = worker?.getAvailableSlots() ?? 0;
            if (sampleWindow && worker && availableSlots > 0) {
              const plan = sampleTimebaseRef.current.plan(sampleWindow.newestSample, sampleWindow.oldestSample, availableSlots);
              if (plan.droppedLines > 0) {
                setDroppedWaterfallLines((value) => value + plan.droppedLines);
              }
              for (const plannedFrame of plan.frames) {
                const frame = usb ? usb.getFrameEndingAt(fftSize, plannedFrame.endSample) : engine.getIqFrameEndingAt(fftSize, plannedFrame.endSample);
                if (!frame) continue;
                worker.analyze(frame, {
                  endSample: plannedFrame.endSample,
                  sampleRate: effectiveSampleRate,
                  gapRowsBefore: plannedFrame.gapRowsBefore
                });
              }
            }
          }
        } else {
          const intervalMs = 1000 / waterfallLinesPerSecond;
          if (schedule.lastFallbackAnalysisAt === 0 || time - schedule.lastFallbackAnalysisAt >= intervalMs) {
            schedule.lastFallbackAnalysisAt = time;
            const meterSamples=Math.min(32768, Math.round(sampleRate * meterMs/1000));
            const frame = engine.getLatestFrame(Math.max(fftSize,meterSamples));
            if (frame) {
              const {peak,rms,fullScale}=audioLevels(frame,meterSamples,removeDc);
              const analyzed = analyzerRef.current.analyze(frame);
              if (meterText.current) {
                const bin=dominantBin(analyzed.dbfs,zoomRange,minDb);
                const db = (x:number) => x ? (20*Math.log10(x)).toFixed(1) : '−∞';
                const tone = bin > 0 ? (bin*sampleRate/fftSize).toFixed(1)+' Hz' : '—';
                meterText.current.textContent = 'Peak '+db(peak)+' dBFS   ·   RMS '+db(rms)+' dBFS   ·   Top bin '+tone+(fullScale?'   ·   FULL SCALE':'');
              }
              latestNormalizedRef.current = analyzed.normalized;
              renderer.updateSpectrum(analyzed.normalized, peakHold ? analyzed.peakNormalized : null);
              if (!freeze && !waterfallSweepHeld) renderer.appendWaterfallRow(analyzed.normalized);
              schedule.renderDirty = true;
            }
          }
        }
      }

      const schedule = dspScheduleRef.current;
      if (schedule.renderDirty) {
        renderer.render({
          viewMode,
          frequencyScale,
          persistence,
          showPeaks: peakHold,
          sampleRate,
          zoomStart: zoomRange[0],
          zoomEnd: zoomRange[1],
          spectrumSplitRatio,
          waterfallBlackPoint,
          waterfallWhitePoint,
          waterfallGamma,
          waterfall3d,
          waterfall3dCamera: waterfall3dCameraRef.current
        });
        schedule.renderDirty = false;
      }
    }

    const meter = fpsMeterRef.current;
    meter.frames += 1;

    if (meter.lastTime === 0) {
      meter.lastTime = time;
    }

    const elapsed = time - meter.lastTime;
    if (elapsed >= 500) {
      setFps((meter.frames * 1000) / elapsed);
      meter.frames = 0;
      meter.lastTime = time;
    }
  });

  useEffect(() => {
    dspScheduleRef.current.renderDirty = true;
  }, [frequencyScale, peakHold, persistence, sampleRate, spectrumSplitRatio, viewMode, waterfall3d, waterfallBlackPoint, waterfallGamma, waterfallWhitePoint, zoomRange]);

  useEffect(() => () => {
    if (centerFrequencyRafRef.current !== null) window.cancelAnimationFrame(centerFrequencyRafRef.current);
  }, []);

  const scheduleCenterFrequency = useCallback((frequencyHz: number): void => {
    pendingCenterFrequencyRef.current = Math.min(RSP1_MAX_FREQUENCY_HZ, Math.max(RSP1_MIN_FREQUENCY_HZ, frequencyHz));
    if (centerFrequencyRafRef.current !== null) return;
    centerFrequencyRafRef.current = window.requestAnimationFrame(() => {
      centerFrequencyRafRef.current = null;
      const nextFrequency = pendingCenterFrequencyRef.current;
      pendingCenterFrequencyRef.current = null;
      if (nextFrequency === null) return;
      setRsp1Hardware((control) => control.centerFrequencyHz === nextFrequency ? control : { ...control, centerFrequencyHz: nextFrequency });
    });
  }, []);

  const dynamicRange = maxDb - minDb;
  const waterfallGeometry = useMemo(
    () => deriveWaterfallGeometry(displayBinCount, waterfallLinesPerSecond),
    [displayBinCount, waterfallLinesPerSecond]
  );
  const fftHopSamples = waterfallTimebase.hopSamples;
  const fftWindowMilliseconds = waterfallTimebase.fftWindowMilliseconds;

  const sweepToPointer = useCallback((event: PointerEvent<HTMLButtonElement>): void => {
    const anchor = sweepAnchorRef.current;
    if (!anchor) return;
    const deltaHz = Math.round((event.clientX - anchor.clientX) * HEADER_SWEEP_HZ_PER_PIXEL);
    const centerFrequencyHz = Math.min(
      RSP1_MAX_FREQUENCY_HZ,
      Math.max(RSP1_MIN_FREQUENCY_HZ, anchor.centerFrequencyHz + deltaHz)
    );
    scheduleCenterFrequency(centerFrequencyHz);
  }, [scheduleCenterFrequency]);

  const handleSweepPointerDown = useCallback((event: PointerEvent<HTMLButtonElement>): void => {
    if (source !== 'rsp1') return;
    sweepActiveRef.current = true;
    sweepAnchorRef.current = { clientX: event.clientX, centerFrequencyHz: rsp1Hardware.centerFrequencyHz };
    setSweeping(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }, [rsp1Hardware.centerFrequencyHz, source]);

  const handleSweepPointerMove = useCallback((event: PointerEvent<HTMLButtonElement>): void => {
    if (sweepActiveRef.current && source === 'rsp1') sweepToPointer(event);
  }, [source, sweepToPointer]);

  const stopSweeping = useCallback((event: PointerEvent<HTMLButtonElement>): void => {
    sweepActiveRef.current = false;
    sweepAnchorRef.current = null;
    setSweeping(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }, []);

  const handleFrequencyWheel = useCallback((event: React.WheelEvent<HTMLButtonElement>): void => {
    if (source !== 'rsp1') return;
    event.preventDefault();
    const normalizedDelta = event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? event.deltaY * HEADER_WHEEL_DELTA
      : event.deltaY;
    headerWheelDeltaRef.current += normalizedDelta;
    const steps = Math.trunc(headerWheelDeltaRef.current / HEADER_WHEEL_DELTA);
    if (steps === 0) return;
    headerWheelDeltaRef.current -= steps * HEADER_WHEEL_DELTA;
    setRsp1Hardware((control) => ({
      ...control,
      centerFrequencyHz: Math.min(
        RSP1_MAX_FREQUENCY_HZ,
        Math.max(RSP1_MIN_FREQUENCY_HZ, control.centerFrequencyHz - steps * HEADER_WHEEL_STEP_HZ)
      )
    }));
  }, [source]);

  const tuneBy = useCallback((deltaHz: number): void => {
    setRsp1Hardware((control) => ({
      ...control,
      centerFrequencyHz: Math.min(RSP1_MAX_FREQUENCY_HZ, Math.max(RSP1_MIN_FREQUENCY_HZ, control.centerFrequencyHz + deltaHz))
    }));
  }, []);

  const startFrequencyEditing = useCallback((): void => {
    if (source !== 'rsp1') return;
    sweepActiveRef.current = false;
    setSweeping(false);
    setFrequencyDraft(formatEditableFrequency(rsp1Hardware.centerFrequencyHz));
    setFrequencyEditError(null);
    setFrequencyEditing(true);
  }, [rsp1Hardware.centerFrequencyHz, source]);

  const cancelFrequencyEditing = useCallback((): void => {
    setFrequencyEditing(false);
    setFrequencyEditError(null);
  }, []);

  const commitFrequencyEditing = useCallback((): void => {
    const frequencyHz = parseFrequencyInput(frequencyDraft);
    if (frequencyHz === null || frequencyHz < RSP1_MIN_FREQUENCY_HZ || frequencyHz > RSP1_MAX_FREQUENCY_HZ) {
      setFrequencyEditError('Enter 10 kHz–2 GHz (for example 100.1M).');
      return;
    }

    setRsp1Hardware((control) => ({ ...control, centerFrequencyHz: frequencyHz }));
    setFrequencyEditing(false);
    setFrequencyEditError(null);
  }, [frequencyDraft]);

  const setQuickDemodulation = useCallback((mode: DemodulationMode): void => {
    setActiveDemodulation((control) => ({
      ...control,
      mode,
      bandwidthHz: espIq ? Math.min(DEFAULT_DEMODULATION_BANDWIDTH_HZ[mode], Math.floor(effectiveSampleRate * 0.8)) : DEFAULT_DEMODULATION_BANDWIDTH_HZ[mode],
      offsetHz: ['usb', 'lsb', 'cw'].includes(mode) && control.offsetHz === 0 ? 1500 : control.offsetHz
    }));
  }, [effectiveSampleRate, espIq, setActiveDemodulation]);

  const patchRsp1Hardware = useCallback((patch: Partial<Rsp1HardwareControl>): void => {
    setRsp1Hardware((control) => normalizeRsp1FrontEnd({ ...control, ...patch }, rsp1HardwareVersion));
  }, [rsp1HardwareVersion]);

  const updateWaterfall3dCamera = useCallback((deltaX: number, deltaY: number, pan: boolean): void => {
    const current = waterfall3dCameraRef.current;
    waterfall3dCameraRef.current = pan
      ? { ...current, panX: Math.min(1.2, Math.max(-1.2, current.panX + deltaX * 0.006)) }
      : {
          ...current,
          yaw: Math.min(1.25, Math.max(-1.25, current.yaw + deltaX * 0.009)),
          pitch: Math.min(1.18, Math.max(0.18, current.pitch + deltaY * 0.008))
        };
    dspScheduleRef.current.renderDirty = true;
  }, []);

  const zoomWaterfall3dCamera = useCallback((delta: number): void => {
    const current = waterfall3dCameraRef.current;
    waterfall3dCameraRef.current = { ...current, zoom: Math.min(3.4, Math.max(0.78, current.zoom + delta * 0.0018)) };
    dspScheduleRef.current.renderDirty = true;
  }, []);

  const resetWaterfall3dCamera = useCallback((): void => {
    waterfall3dCameraRef.current = { yaw: 0, pitch: 0.62, zoom: 1.34, panX: 0, heightScale: 1, timeScale: 1 };
    setWaterfall3dHeightScale(1);
    setWaterfall3dTimeScale(1);
    dspScheduleRef.current.renderDirty = true;
  }, []);

  const setWaterfall3dScale = useCallback((kind: 'heightScale' | 'timeScale', value: number): void => {
    waterfall3dCameraRef.current = { ...waterfall3dCameraRef.current, [kind]: value };
    if (kind === 'heightScale') setWaterfall3dHeightScale(value);
    else setWaterfall3dTimeScale(value);
    dspScheduleRef.current.renderDirty = true;
  }, []);

  const receiverStatus = source === 'esp-sdr'
    ? { label: running ? `ESP-SDR ${browser?'WebUSB':espControl.port}` : error ? 'ESP-SDR unavailable' : 'ESP-SDR stopped', tone: running ? 'live' : error ? 'error' : 'neutral' }
    : source === 'microphone' || source === 'file'
    ? { label: running ? 'Audio live' : error ? 'Audio unavailable' : 'Audio ready', tone: running ? 'live' : error ? 'error' : 'neutral' }
    : source !== 'rsp1'
    ? { label: 'Simulation', tone: 'neutral' }
    : running
      ? { label: 'RSP1 connected', tone: 'live' }
      : error
        ? { label: 'RSP1 unavailable', tone: 'error' }
        : { label: 'RSP1 stopped', tone: 'neutral' };

  const closeTx = useCallback(() => {
    setTxOpen(false);
    requestAnimationFrame(() => txTab.current?.focus());
  }, []);
  useEffect(() => {
    if (receiverShell.current) receiverShell.current.inert = txOpen || monitorOpen || emiOpen;
  }, [txOpen, monitorOpen, emiOpen]);

  const captureForTxLab = useCallback(async (rate: number): Promise<Float32Array> => {
    const session = espSourceRef.current;
    if (!running || source !== 'esp-sdr' || !session) throw new Error('Start a native ESP-SDR RX session first.');
    if (espZephyr) {
      if (rate !== espDisplayRate(espControl)) throw new Error('Set the reference rate to the current Zephyr USB I/Q rate.');
      const result = await session.requestEspCommand('IQREC');
      const payload = result.payloadHex;
      if (!payload) throw new Error('Zephyr returned no contiguous I/Q samples.');
      const bytes = new Uint8Array(payload.length / 2);
      for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(payload.slice(i * 2, i * 2 + 2), 16);
      const { decodeCapture } = await import('./dsp/TxLab');
      return decodeCapture(bytes.buffer, 'cs8');
    }
    const decimation = [64, 128, 256, 512, 1024].find(value => Math.floor(espControl.sampleRate / value) === rate);
    if (!decimation || rate > 250000) throw new Error('Set the reference rate to the ESP ADC rate divided by 64, 128, 256, 512 or 1024, at most 250 kS/s.');
    const rateCode = espControl.sampleRate === 16000000 ? 6 : espControl.sampleRate === 40000000 ? 1 : 0;
    const result = await session.requestEspCommand(`IQREC 250 ${decimation} 8 ${rateCode} 7 ${espControl.mode === 'iq' ? espControl.iqMode ?? 0 : 0}`);
    if (!result.payloadHex) throw new Error('ESP returned no I/Q samples.');
    const { decodeNativeIqRecording } = await import('./dsp/TxLab');
    return decodeNativeIqRecording(result.payloadHex, 8, decimation);
  }, [espControl, espZephyr, running, source]);

  return (
    <>
    <div ref={receiverShell} className={`app-shell ${settingsOpen ? 'settings-open' : 'settings-closed'}`}>
      <header className="app-header">
        <div className="app-title">
          <span className="brand-mark" aria-hidden="true"><i /><i /><i /><i /><i /></span>
          <span className="brand-name">SolidStateSDR</span>
          <span className={`device-status ${receiverStatus.tone}`} role="status" title={error ?? undefined}>
            <i aria-hidden="true" />{receiverStatus.label}
          </span>
        </div>
        <label className="header-source-select">
          <span>Source</span>
          <select value={source} disabled={running || starting || discovering} onChange={(event) => {
            const next = event.target.value as AudioSourceKind;
            setSource(next);
            setProbeOpen(false); setTrackInfo(undefined); setChannel('mix');
            setWaterfall3d(false);setFreeze(false);setProcessing('');
            setSettingsOpen(next==='rsp1' && window.innerWidth>=1100);
            setCursorFrequency(null);setCursorLevel(null);
            latestNormalizedRef.current=null;
            rendererRef.current?.clearWaterfall();
            if(next==='rsp1'||next==='esp-sdr'){
              setSpectrumSplitRatio(0.14);setWindowFunction('hann');setPeakHold(true);
              setWaterfallBlackPoint(0.02);setWaterfallWhitePoint(0.9);setWaterfallGamma(0.78);
            }
            setError(null);
            setSampleRate(0);
            if (next !== 'esp-sdr' && next !== 'rsp1') {
              applyAudioProfile(next==='sine'||next==='multitone'?'tone':'general');
            }
            setFrequencyEditing(false);
            if (next === 'esp-sdr') { setFrequencyScale('linear'); setViewMode('split'); setFftSize(espControl.bins); setMinDb(-100); setMaxDb(-25); setSettingsOpen(true); }
            if (next === 'rsp1') {
              setFftSize(INITIAL_FFT_SIZE);
              setFrequencyScale('linear');
              setViewMode('split');
              setMinDb(-80);
              setMaxDb(-10);
              setRsp1HardwareVersion(0);
            }
            setZoomRange([0, 1]);
          }}>
            {localBackend && <option value="rsp1">SDRplay RSP1</option>}
            <option value="esp-sdr">{browser ? 'ESP-SDR · WebUSB' : 'ESP-SDR · native USB'}</option>
            <option value="microphone">Audio input</option>
            <option value="file">Audio file</option>
            <option value="sine">Sine</option>
            <option value="multitone">Multi-Tone</option>
            <option value="sweep">Sweep</option>
            <option value="whiteNoise">White Noise</option>
            <option value="pinkNoise">Pink Noise</option>
          </select>
        </label>
        {source === 'rsp1' && <div className="header-hardware-controls" aria-label="RSP1 receiver controls">
          <label>
            <span>Rate</span>
            <select value={rsp1Hardware.sampleRate} onChange={(event) => patchRsp1Hardware({ sampleRate: Number(event.target.value) })} disabled={source !== 'rsp1'}>
              {SAMPLE_RATE_OPTIONS.map((rate) => <option key={rate.value} value={rate.value}>{rate.label}</option>)}
            </select>
          </label>
          <label>
            <span>Gain red.</span>
            <select value={rsp1Hardware.gainReductionDb} onChange={(event) => patchRsp1Hardware({ gainReductionDb: Number(event.target.value) })} disabled={source !== 'rsp1' || agcEnabled}>
              {GAIN_REDUCTION_OPTIONS.map((gainDb) => <option key={gainDb} value={gainDb}>{gainDb} dB</option>)}
            </select>
          </label>
          <label>
            <span>LNA</span>
            <select value={rsp1Hardware.lnaState ?? 0} onChange={(event) => patchRsp1Hardware({ lnaState: Number(event.target.value) })} disabled={source !== 'rsp1' || agcEnabled}>
              {availableLnaStates.map((state) => <option key={state} value={state}>State {state}</option>)}
            </select>
          </label>
          <button
            type="button"
            className={`header-agc-toggle ${agcEnabled ? 'active' : ''}`}
            aria-pressed={agcEnabled}
            disabled={source !== 'rsp1'}
            onClick={() => patchRsp1Hardware({ agcMode: agcEnabled ? 'disabled' : '50hz' })}
          >AGC {agcEnabled ? 'On' : 'Off'}</button>
        </div>}
        {source === 'esp-sdr' && <div className="header-hardware-controls" aria-label="ESP-SDR receiver controls">
          <label><span>ESP transport</span><select value={espZephyr ? 'zephyr' : 'serial'} disabled={running || starting}
            onChange={event => patchEsp(event.target.value === 'zephyr'
              ? { port: 'WINUSB', sampleRate: 125000, mode: 'iq', bins: 2048 }
              : { ...ESP_DEFAULT, mhz: espControl.mhz, gainIndex: espControl.gainIndex })}>
            <option value="zephyr">{browser?'Zephyr · WebUSB':'Zephyr · WinUSB'}</option>{!browser && <option value="serial">Legacy · USB serial</option>}
          </select></label>
          {!espZephyr && <label><span>USB port</span><input aria-label="ESP-SDR COM port" value={espControl.port} disabled={running || starting} onChange={(event) => setEspControl((c) => ({ ...c, port: event.target.value.toUpperCase() }))} /></label>}
          <label><span>{espZephyr ? 'USB I/Q rate' : 'ADC rate'}</span><select disabled={browser && (starting||running)} value={espControl.sampleRate} onChange={(event) => patchEsp({ sampleRate: Number(event.target.value) })}>{(espZephyr ? ESP_ZEPHYR_RATES : [16000000, 40000000, 80000000]).map((rate) => <option key={rate} value={rate}>{espZephyr ? `${rate / 1000} kS/s` : `${rate / 1000000} MS/s`}</option>)}</select></label>
          <label><span>RF gain index</span><select disabled={browser && (starting||running)} value={espControl.gainIndex} onChange={(event) => patchEsp({ gainIndex: Number(event.target.value) })}><option value={-1}>Hardware AGC</option>{Array.from({ length: 83 }, (_, index) => <option key={index} value={index}>Index {index}</option>)}</select></label>
        </div>}
        {audioSource ? <div className="audio-device">
          {source === 'microphone' ? <><label>Local input
            <select disabled={running || starting || discovering} value={deviceId} onChange={e=>{setDeviceId(e.target.value); setChannel('mix'); setError(null); applyAudioProfile('general');}}>
              <option value="">System default</option>
              {inputs.map((d,i)=><option key={d.deviceId} value={d.deviceId}>{d.label || 'Input '+(i+1)}</option>)}
            </select></label>
            {!running && !inputs.some(d=>d.label) && <button type="button" disabled={starting||discovering} onClick={()=>void discoverInputs()}>{discovering?'Checking…':'Show devices'}</button>}
          </> : source === 'file' ? <label>Local file · loop
              <input type="file" accept="audio/*" disabled={running || starting} onChange={e=>setFile(e.target.files?.[0] ?? null)} /></label> : <strong>Test signal</strong>}
          {externalAudio && <label>Channel
            <select aria-label="Channel" value={channel} disabled={running || starting} onChange={e=>setChannel(e.target.value as Channel)}>
              <option value="mix">Mono mix</option><option value="left">Left / 1</option><option value="right">Right / 2</option>
            </select>
          </label>}
          <span>{running ? Math.round(zoomRange[0]*sampleRate/2)+' – '+Math.round(zoomRange[1]*sampleRate/2)+' Hz · '+(sampleRate/fftSize).toFixed(2)+' Hz/bin' : 'Local analysis · no upload'}</span>
        </div> : source === 'esp-sdr' ? <div className="header-frequency esp-frequency"><label className="header-frequency-label" htmlFor="esp-frequency">ESP-SDR center · MHz</label><input id="esp-frequency" className="header-frequency-input" type="number" min={100} max={6000} step={1} disabled={browser && (starting||running)} value={espControl.mhz} onChange={(event) => { const mhz = Number(event.target.value); if (Number.isInteger(mhz) && mhz >= 100 && mhz <= 6000) setEspControl((c) => ({ ...c, mhz })); }} /><span className="header-frequency-hint">ESP32-S3 · 2.4 GHz RF · 1 MHz tuning · PLL lock outside band not guaranteed</span></div> : <div className="header-frequency-tune">
          <button type="button" onClick={() => tuneBy(-quickTuningStepHz)} disabled={source !== 'rsp1'} aria-label={`Tune down ${quickTuningStepHz} Hz`}>−{quickTuningStepHz / 1000}k</button>
          {frequencyEditing ? (
            <div className="header-frequency frequency-editing">
              <label className="header-frequency-label" htmlFor="header-frequency-input">Center frequency</label>
              <form className="header-frequency-form" onSubmit={(event) => { event.preventDefault(); commitFrequencyEditing(); }}>
                <input
                  ref={frequencyInputRef}
                  id="header-frequency-input"
                  className="header-frequency-input"
                  value={frequencyDraft}
                  aria-invalid={frequencyEditError ? 'true' : undefined}
                  aria-describedby="header-frequency-edit-hint"
                  aria-label="Center frequency in Hz, kHz, MHz, or GHz"
                  onChange={(event) => { setFrequencyDraft(event.target.value); setFrequencyEditError(null); }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitFrequencyEditing();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      cancelFrequencyEditing();
                    }
                  }}
                  onBlur={cancelFrequencyEditing}
                />
              </form>
              <span id="header-frequency-edit-hint" className={`header-frequency-hint ${frequencyEditError ? 'error' : ''}`}>{frequencyEditError ?? 'Enter: tune · Esc: cancel · 4724 = 4.724 MHz · 433000 = 433 MHz'}</span>
            </div>
          ) : (
            <button
              type="button"
              className={`header-frequency ${sweeping ? 'sweeping' : ''}`}
              disabled={source !== 'rsp1'}
              aria-label={`Center frequency ${formatCenterFrequency(rsp1Hardware.centerFrequencyHz)}. Double-click for direct entry. Hold and drag left or right to tune relative to the current center frequency.`}
              aria-pressed={sweeping}
              onWheel={handleFrequencyWheel}
              onPointerDown={handleSweepPointerDown}
              onPointerMove={handleSweepPointerMove}
              onPointerUp={stopSweeping}
              onPointerCancel={stopSweeping}
              onDoubleClick={startFrequencyEditing}
            >
              <span className="header-frequency-label">Center frequency</span>
              <span className="header-frequency-value"><FrequencyDigitScroller frequencyHz={rsp1Hardware.centerFrequencyHz} onTuneDelta={tuneBy} /></span>
              <span className="header-frequency-hint">{sweeping ? 'Sweeping relative to start frequency · release to hold' : 'Double-click: direct entry · Wheel: ±10 kHz · Hold + drag: relative tune'}</span>
            </button>
          )}
          <button type="button" onClick={() => tuneBy(quickTuningStepHz)} disabled={source !== 'rsp1'} aria-label={`Tune up ${quickTuningStepHz} Hz`}>+{quickTuningStepHz / 1000}k</button>
        </div>}
        <div className="header-actions">
          <button className="settings-toggle" type="button" aria-controls="advanced-sidebar" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}><span aria-hidden="true">⚙</span>Settings</button>
          <button className="header-start" onClick={() => void handleStart()} disabled={running || starting || discovering || (source==='file' && !selectedFile)}>{starting ? 'Connecting…' : 'Start'}</button>
          <button className="header-stop" onClick={() => void handleStop()} disabled={!running}>Stop</button>
        </div>
      </header>

      <section className="operator-strip" aria-label={audioSource ? 'Audio measurements' : source === 'esp-sdr' ? 'ESP-SDR spectrum controls' : 'Receiver operator controls'}>
        {source === 'esp-sdr' && <>
          <label><span>Signal path</span><select aria-label="ESP signal path" value={espControl.mode ?? 'spectrum'} disabled={espZephyr || running || starting} onChange={e => patchEsp({ mode: e.target.value as 'spectrum' | 'iq' })}><option value="spectrum">ESP FFT · wideband</option><option value="iq">{browser?'WebUSB IQ + audio':'Native IQ DSP + audio'}</option></select></label>
          <label><span>{espIq ? (browser ? 'Browser FFT' : 'Native FFT') : 'On-device FFT'}</span><select aria-label="ESP FFT bins" value={espControl.bins} onChange={e => patchEsp({ bins: Number(e.target.value) })}>{(espIq ? [1024,2048,4096,8192,16384,32768].filter(n => espControl.durationMs === 0 || n <= effectiveSampleRate * (espControl.durationMs ?? 500) / 1000) : [256,512,1024,2048]).map(n => <option key={n} value={n}>{n} bins</option>)}</select></label>
          {!espIq && <span>Hann · {espControl.detector === 1 ? 'max' : 'mean'} · {espControl.durationMs === 0 ? 'continuous · interruptions on control changes' : `${espControl.durationMs ?? 500} ms runs · gaps at boundaries`}</span>}
        </>}
        {audioSource && <>
          <label>Profile<select value={profile} onChange={e=>applyAudioProfile(e.target.value as Profile)}>{Object.entries(profiles).map(([k,p])=><option key={k} value={k}>{p.label}</option>)}</select></label>
          <label>FFT<select value={fftSize} onChange={e=>setFftSize(+e.target.value)}>{[1024,2048,4096,8192,16384,32768].map(n=><option key={n}>{n}</option>)}</select></label>
          <label>Meter<select value={meterMs} onChange={e=>setMeterMs(+e.target.value)}>
            {[20,50,125,250,500].map(ms=><option key={ms} value={ms}>{ms} ms</option>)}
          </select></label>
          <label className="audio-dc"><input type="checkbox" checked={removeDc} onChange={e=>{setRemoveDc(e.target.checked);analyzerRef.current.clearState();rendererRef.current?.clearWaterfall();}}/>Remove DC</label>
          {running ? <output ref={meterText} className="audio-reading" aria-live="off"/> :
            <span>{source==='microphone' ? 'Start with selected input' : source==='file' && !selectedFile ? 'Choose an audio file above' : 'Press Start to analyse'}</span>}
          {running && source==='microphone' && processing && <span role="alert">Active: {processing}</span>}
        </>}
        {(source === 'rsp1' || espIq) && <>
        <label>
          <span>Demod</span>
          <select value={activeDemodulation.mode} onChange={(event) => setQuickDemodulation(event.target.value as DemodulationMode)} disabled={source !== 'rsp1' && !espIq}>
            {QUICK_DEMODULATION_MODES.map((mode) => <option key={mode.value} value={mode.value} disabled={espIq && mode.value === 'wfm' && effectiveSampleRate < 200000}>{mode.label}</option>)}
          </select>
        </label>
        <label>
          <span>Bandwidth</span>
          <select value={activeDemodulation.bandwidthHz} onChange={(event) => setActiveDemodulation((control) => ({ ...control, bandwidthHz: Number(event.target.value) }))} disabled={source !== 'rsp1' && !espIq}>
            {Array.from(new Set([...DEMODULATION_BANDWIDTH_OPTIONS[activeDemodulation.mode], activeDemodulation.bandwidthHz])).filter(bandwidthHz => !espIq || bandwidthHz <= effectiveSampleRate * 0.8).map((bandwidthHz) => <option key={bandwidthHz} value={bandwidthHz}>{formatBandwidth(bandwidthHz)}</option>)}
          </select>
        </label>
        {!espIq && <label>
          <span>Step</span>
          <select value={quickTuningStepHz} onChange={(event) => setQuickTuningStepHz(Number(event.target.value))} disabled={source !== 'rsp1'}>
            {QUICK_TUNING_STEPS.map((step) => <option key={step} value={step}>{formatBandwidth(step)}</option>)}
          </select>
        </label>}
        </>}
        {source === 'rsp1' && <button type="button" className="tx-tab-button" aria-pressed={probeOpen} onClick={() => {setProbeOpen(!probeOpen); setSettingsOpen(true); if (!probeOpen) {setViewMode("split"); setFrequencyScale("linear");}}}>Near field</button>}
        {localBackend && source==='rsp1' && <button type="button" className="tx-tab-button" onClick={()=>setEmiOpen(true)}>EMI Comparison</button>}
        {!browser && source==='esp-sdr' && <><button type="button" className="tx-tab-button" aria-controls="channel-monitor" aria-expanded={monitorOpen}
          onClick={() => setMonitorOpen(true)}>Channel Monitor</button>
        <button className="tx-tab-button" id="tx-tab" ref={txTab} type="button" aria-controls="tx-panel" aria-expanded={txOpen}
          onClick={() => { setTxMounted(true); setTxOpen(true); }}>TX Lab</button></>}
      </section>

      {(settingsOpen || (probeOpen && source === "rsp1")) && <aside style={settingsOpen ? undefined : {display:"none"}} id="advanced-sidebar" className="settings-sidebar" aria-label="Advanced receiver and display settings">
        <div className="sidebar-heading"><span>{source==='microphone'?'Audio input':source==='file'?'Audio file':audioSource?'Test signal':source==='rsp1'?'RSP1 settings':'ESP-SDR settings'}</span><button type="button" aria-label="Close advanced settings" onClick={() => setSettingsOpen(false)}>×</button></div>
    {probeOpen && source === 'rsp1' && <div><Suspense fallback="Loading…">
      <NearField key={JSON.stringify([rsp1Hardware,fftSize,windowFunction,rsp1Demodulation.dcRemove,running,paused])} feed={probeFeed} zoom={zoomRange} split={viewMode==="split"?spectrumSplitRatio:viewMode==="spectrum"?1:0}
        ready={running && !paused && !agcEnabled} center={rsp1Hardware.centerFrequencyHz} rate={effectiveSampleRate}
        low={minDb} high={maxDb} size={fftSize} windowType={windowFunction} sizes={FFT_OPTIONS} resize={setFftSize}
        gain={rsp1Hardware.gainReductionDb} lna={rsp1Hardware.lnaState ?? 0}
        excluded={rsp1Demodulation.dcRemove ? rsp1LoOffsetHz : null} close={() => setProbeOpen(false)} />
    </Suspense></div>}
        {audioSource && <section className="settings-section">
          <h2>{externalAudio?'Audio measurement':'Signal analysis'}</h2>
          {running && sampleRate*meterMs>32768000 && <p className="settings-note">Limited to {(32768000/sampleRate).toFixed(1)} ms by the capture buffer.</p>}
          <label><span>Frequency axis</span><select value={frequencyScale} onChange={e=>setFrequencyScale(e.target.value as FrequencyScale)}>
            <option value="linear">Linear</option><option value="log">Logarithmic</option>
          </select></label>
          <div className="settings-derived"><span>Analysis rate</span><strong>{running?sampleRate+' Hz':'On start'}</strong></div>
          {running && <div className="settings-derived"><span>FFT duration</span><strong>{(1000*fftSize/sampleRate).toFixed(1)} ms</strong></div>}
          {source==='microphone' && <>
            <p className="settings-note">Requests unprocessed audio. Stop to change input or channel.</p>
            {running && <>
              <div className="settings-derived"><span>Input track</span><strong>{trackInfo?.sampleRate??'—'} Hz · {trackInfo?.channelCount??'—'} ch</strong></div>
              {(['autoGainControl','echoCancellation','noiseSuppression'] as const).map((key,i)=>
                <div className="settings-derived" key={key}><span>{['Auto gain','Echo cancellation','Noise suppression'][i]}</span><strong>{trackInfo?.[key]===undefined?'Unknown':trackInfo[key]?'On':'Off'}</strong></div>)}
            </>}
          </>}
          {source==='file' && <p className="settings-note">Looping local file · playback muted</p>}
          <button type="button" className="waterfall3d-reset" onClick={()=>applyAudioProfile(profile)}>Restore profile defaults</button>
        </section>}
        {source === 'esp-sdr' && (espZephyr ? <section className="settings-section">
          <h2>Zephyr · native USB</h2>
          <p className="settings-note">This transport uses the selected live I/Q rate, not the internal ADC rate. The legacy SRAM and PSRAM recording commands are not exposed by osmosdr.</p>
          <label><span>Analog bandwidth</span><select disabled={browser && (starting||running)} value={espControl.bandwidthMhz ?? 0} onChange={e => patchEsp({ bandwidthMhz: Number(e.target.value) })}>
            <option value={0}>Automatic</option>
            {[13, 20, 30, 40, 50, 60, 69].map(mhz => <option key={mhz} value={mhz}>{mhz} MHz</option>)}
          </select></label>
        </section> : <>
          <EspHighSpeedCapture port={espControl.port} mhz={espControl.mhz} running={running || starting} />
          <EspSdrSettings control={espControl} patch={patchEsp} connected={running} device={espDevice} telemetry={espTelemetry} request={command => espSourceRef.current?.requestEspCommand(command) ?? Promise.reject(new Error('Connect ESP-SDR first.'))} />
        </>)}
        {source === 'rsp1' && <section className="settings-section">
          <h2>Receiver hardware</h2>
          <div className="settings-derived"><span>Connection</span><strong>{receiverStatus.label}</strong></div>
          <div className="settings-derived"><span>Device</span><strong>{rsp1HardwareVersion === 255 ? 'RSP1A' : rsp1HardwareVersion > 0 ? `RSP1 hw=${rsp1HardwareVersion}` : running ? 'Detecting…' : 'Checked on Start'}</strong></div>
          <p className="settings-note">Rate, gain reduction, LNA state and AGC are in the header. AGC owns RF gain and LNA while enabled.</p>
          <details className="advanced-group">
            <summary>AGC response</summary>
            <label><span>Response speed</span><select value={(rsp1Hardware.agcMode ?? '50hz') === 'disabled' ? '50hz' : rsp1Hardware.agcMode} onChange={(event) => patchRsp1Hardware({ agcMode: event.target.value as Rsp1AgcMode })} disabled={source !== 'rsp1' || !agcEnabled}>{RSP1_AGC_RESPONSE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            <div className="settings-derived"><span>AGC target</span><strong>−60 dBFS · RSP1 default</strong></div>
          </details>
          <details className="advanced-group">
            <summary>Tuner path</summary>
            <label><span>IF type</span><select value={rsp1Hardware.ifType ?? 'zero'} onChange={(event) => patchRsp1Hardware({ ifType: event.target.value as Rsp1IfType })} disabled={source !== 'rsp1'}>{RSP1_IF_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            <label><span>LO mode</span><select value={rsp1Hardware.loMode ?? 'auto'} onChange={(event) => patchRsp1Hardware({ loMode: event.target.value as Rsp1LoMode })} disabled={source !== 'rsp1'}>{RSP1_LO_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            <div className="settings-derived"><span>LO offset</span><strong>{formatBandwidth(rsp1LoOffsetHz)} active</strong></div>
          </details>
          <details className="advanced-group">
            <summary>DC and IQ correction</summary>
            <label className="settings-check"><input type="checkbox" checked={rsp1Hardware.hardwareDcOffset !== false} onChange={(event) => patchRsp1Hardware({ hardwareDcOffset: event.target.checked })} disabled={source !== 'rsp1'} /><span>Hardware DC correction</span></label>
            <label className="settings-check"><input type="checkbox" checked={rsp1Hardware.hardwareIqCorrection !== false} onChange={(event) => patchRsp1Hardware({ hardwareIqCorrection: event.target.checked })} disabled={source !== 'rsp1'} /><span>Hardware IQ correction</span></label>
            <label className="settings-check"><input type="checkbox" checked={rsp1Demodulation.dcRemove} onChange={(event) => setRsp1Demodulation((control) => ({ ...control, dcRemove: event.target.checked }))} disabled={source !== 'rsp1'} /><span>DSP DC blocker · optional</span></label>
            <p className="settings-note">Use the DSP blocker only for a residual centre spike after hardware DC correction. It is off by default so a wanted centre-frequency signal is retained.</p>
          </details>
          {rsp1HardwareVersion === 255 && <details className="advanced-group">
            <summary>RSP1A extras</summary>
            <label><span>Bias-T</span><select value={rsp1Hardware.biasTEnable === true ? 'on' : 'off'} onChange={(event) => patchRsp1Hardware({ biasTEnable: event.target.value === 'on' })}><option value="off">Off</option><option value="on">On</option></select></label>
            <label><span>RF notch</span><select value={rsp1Hardware.rfNotchEnable === true ? 'on' : 'off'} onChange={(event) => patchRsp1Hardware({ rfNotchEnable: event.target.value === 'on' })}><option value="off">Off</option><option value="on">On</option></select></label>
            <label><span>DAB notch</span><select value={rsp1Hardware.rfDabNotchEnable === true ? 'on' : 'off'} onChange={(event) => patchRsp1Hardware({ rfDabNotchEnable: event.target.value === 'on' })}><option value="off">Off</option><option value="on">On</option></select></label>
          </details>}
        </section>}
        <section className="settings-section">
          <h2>{audioSource?'Spectrum · dBFS':'Display processing'}</h2>
          {source !== 'esp-sdr' && <>{!audioSource && <label><span>FFT</span><select value={fftSize} onChange={(event) => setFftSize(Number(event.target.value))}>{FFT_OPTIONS.filter(n=>!audioSource || n<=32768).map((size) => <option key={size} value={size}>{size / 1024}k</option>)}</select></label>}
          <label><span>Window</span><select value={windowFunction} onChange={(event) => setWindowFunction(event.target.value as WindowFunction)}>{WINDOW_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label></>}
          {source==='rsp1' && <label><span>Spectrum scale</span><select value={selectedLevelPreset(minDb, maxDb)} onChange={(event) => { const preset = RSP1_LEVEL_PRESETS.find((item) => item.label === event.target.value); if (preset) { setMinDb(preset.minDb); setMaxDb(preset.maxDb); } }}>{RSP1_LEVEL_PRESETS.map((preset) => <option key={preset.label} value={preset.label}>{preset.label === 'Weak' ? 'Weak signals' : preset.label === 'Strong' ? 'Strong signals' : 'Normal · default'}</option>)}<option value="Custom" disabled>Custom</option></select></label>}
          <label><span>Display floor · {minDb} dB</span><input type="range" min={-160} max={maxDb - 5} step={1} value={minDb} onChange={event => setMinDb(event.target.valueAsNumber)} /></label>
          <label><span>Reference level · {maxDb} dB</span><input type="range" min={minDb + 5} max={0} step={1} value={maxDb} onChange={event => setMaxDb(event.target.valueAsNumber)} /></label>
          <p className="settings-note">{audioSource ? 'Digital mono levels · dBFS, not calibrated SPL. The browser may resample the input.' : 'Display scale only. Adjust receiver gain in the header.'}</p>
          <label className="settings-check"><input type="checkbox" checked={peakHold} onChange={event => setPeakHold(event.target.checked)} /><span>Peak hold</span></label>
          {espIq && <><label><span>FFT window</span><select value={espWindow} onChange={e => setEspWindow(e.target.value as WindowFunction)}>{WINDOW_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label><label className="settings-check"><input type="checkbox" checked={espDemodulation.dcRemove} onChange={e => setEspDemodulation(c => ({ ...c, dcRemove: e.target.checked }))} /><span>DSP DC blocker</span></label></>}
        </section>
        <section className="settings-section">
          <h2>Waterfall</h2>
          <label><span>View</span><select value={viewMode} onChange={event => {
            const view = event.target.value as ViewMode;
            setViewMode(view);
            if (view !== 'waterfall') setWaterfall3d(false);
          }}><option value="split">Spectrum + waterfall</option><option value="spectrum">Spectrum only</option><option value="waterfall">Waterfall only</option></select></label>
          <label className="settings-check"><input type="checkbox" checked={freeze} onChange={event => setFreeze(event.target.checked)} /><span>Freeze waterfall</span></label>
          <button type="button" className="waterfall3d-reset" onClick={() => setZoomRange([0, 1])}>Reset frequency zoom</button>
          <label><span>Palette</span><select value={palette} onChange={(event) => setPalette(event.target.value as PaletteName)}>{PALETTE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
          <label className="settings-check"><input type="checkbox" checked={waterfall3d} onChange={(event) => { const enabled = event.target.checked; setWaterfall3d(enabled); if (enabled) setViewMode('waterfall'); dspScheduleRef.current.renderDirty = true; }} /><span>3D terrain waterfall</span></label>
          {waterfall3d && <>
            <p className="settings-note">Drag: rotate / tilt · Shift + drag: pan · Wheel: zoom · Double-click: reset view.</p>
            <label><span>Signal height · {waterfall3dHeightScale.toFixed(2)}×</span><input type="range" min={0.25} max={2.5} step={0.05} value={waterfall3dHeightScale} onChange={(event) => setWaterfall3dScale('heightScale', Number(event.target.value))} /></label>
            <label><span>History depth · {waterfall3dTimeScale.toFixed(2)}×</span><input type="range" min={0.35} max={2} step={0.05} value={waterfall3dTimeScale} onChange={(event) => setWaterfall3dScale('timeScale', Number(event.target.value))} /></label>
            <button className="waterfall3d-reset" type="button" onClick={resetWaterfall3dCamera}>Reset 3D view</button>
          </>}
          <p className="settings-note">A 512 × 192 GPU surface uses the full {displayBinCount.toLocaleString('en-US')}-bin native texture: frequency = X, RF level = height, history = depth. It changes no RF or DSP settings.</p>
          <div className="settings-level-preset"><span>Waterfall contrast</span><div><button type="button" onClick={() => { setWaterfallBlackPoint(0.0); setWaterfallWhitePoint(1.0); setWaterfallGamma(1.0); }}>Linear</button><button type="button" onClick={() => { setWaterfallBlackPoint(0.02); setWaterfallWhitePoint(0.9); setWaterfallGamma(0.78); }}>Normal</button><button type="button" onClick={() => { setWaterfallBlackPoint(0.0); setWaterfallWhitePoint(0.72); setWaterfallGamma(0.62); }}>Weak</button></div></div>
          <details className="advanced-group">
            <summary>Manual waterfall contrast</summary>
            <label><span>Black point · {Math.round(waterfallBlackPoint * 100)}%</span><input type="range" min={0} max={Math.round(waterfallWhitePoint * 100) - 5} step={1} value={Math.round(waterfallBlackPoint * 100)} onChange={event => setWaterfallBlackPoint(event.target.valueAsNumber / 100)} /></label>
            <label><span>White point · {Math.round(waterfallWhitePoint * 100)}%</span><input type="range" min={Math.round(waterfallBlackPoint * 100) + 5} max={100} step={1} value={Math.round(waterfallWhitePoint * 100)} onChange={event => setWaterfallWhitePoint(event.target.valueAsNumber / 100)} /></label>
            <label><span>Gamma · {waterfallGamma.toFixed(2)}</span><input type="range" min={0.25} max={2.5} step={0.01} value={waterfallGamma} onChange={event => setWaterfallGamma(event.target.valueAsNumber)} /></label>
          </details>
          <details className="advanced-group">
            <summary>Timing & diagnostics</summary>
            <div className="settings-derived"><span>Realtime display rate</span><strong>{waterfallLinesPerSecond.toFixed(2)} lines/s</strong></div>
            <dl className="timebase-readout">
              <div><dt>FFT hop</dt><dd>{fftHopSamples.toLocaleString('en-US')} samples</dd></div>
              <div><dt>FFT window</dt><dd>{fftWindowMilliseconds.toFixed(3)} ms</dd></div>
              <div><dt>Time per line</dt><dd>{waterfallTimebase.lineMilliseconds.toFixed(1)} ms</dd></div>
              <div><dt>Window / hop</dt><dd>{(waterfallTimebase.windowToHopRatio * 100).toFixed(1)}%</dd></div>
              <div><dt>Bin width</dt><dd>{waterfallTimebase.binWidthHz.toFixed(2)} Hz</dd></div>
              <div><dt>Display bins</dt><dd>{displayBinCount.toLocaleString('en-US')} · {source === 'rsp1' || source === 'esp-sdr' ? 'complex IQ' : 'real one-sided'}</dd></div>
              <div><dt>History</dt><dd>{waterfallGeometry.historySeconds.toFixed(1)} s / {waterfallGeometry.rows} rows</dd></div>
              {!audioSource && <><div><dt>Data-gap rows</dt><dd>{droppedWaterfallLines}</dd></div>
              <div><dt>Missing time</dt><dd>{(droppedWaterfallLines / waterfallLinesPerSecond).toFixed(3)} s</dd></div></>}
            </dl>
          </details>
        </section>
        {(source === 'rsp1' || espIq) && <section className="settings-section">
          <h2>Audio</h2>
          {(source === 'rsp1' || espIq) && <label><span>Demodulation offset · Hz</span><input type="number" step={100} value={activeDemodulation.offsetHz} onChange={event => {
            const offset = event.target.valueAsNumber;
            const limit = Math.max(0, Math.floor((effectiveSampleRate - activeDemodulation.bandwidthHz) / 2));
            if (Number.isFinite(offset)) setActiveDemodulation(control => ({ ...control, offsetHz: Math.min(limit, Math.max(-limit, Math.round(offset))) }));
          }} /></label>}
          <label><span>Volume · {Math.round((audioMuted ? 0 : audioVolume) * 100)}%</span><input type="range" min={0} max={1} step={0.01} value={audioVolume} onChange={(event) => setAudioVolume(Number(event.target.value))} /></label>
          <label className="settings-check"><input type="checkbox" checked={audioMuted} onChange={(event) => setAudioMuted(event.target.checked)} /><span>Mute</span></label>
          <label><span>Squelch</span><select value={squelchDb} onChange={(event) => setSquelchDb(Number(event.target.value))}><option value={-120}>Off</option><option value={-70}>−70 dB</option><option value={-60}>−60 dB</option><option value={-50}>−50 dB</option><option value={-40}>−40 dB</option><option value={-30}>−30 dB</option></select></label>
        </section>}
        {source==='esp-sdr' && !espZephyr && <section className="settings-section">
          <h2>Bluetooth · live decoder</h2>
          <BleLive enabled={source === 'esp-sdr' && !espZephyr && running && espDevice['TRANSPORT?']?.startsWith('TRANSPORT USB')}
            tunedMhz={espDevice.appliedTune === `${espControl.mhz} 0` && !espControl.offsetKhz ? espControl.mhz : null}
            tune={mhz => patchEsp({ mhz, offsetKhz: 0 })}
            capture={async () => {
              const session = espSourceRef.current;
              if (!session) throw new Error('Start ESP-SDR Legacy RX first.');
              return (await session.requestEspCommand(BLE_BURST_COMMAND)).payloadHex;
            }} />
        </section>}
        {source==='esp-sdr' && <BleDecoder />}
      </aside>}

      <StatsBar
        sampleRate={sampleRate}
        fftSize={fftSize}
        fps={fps}
        dynamicRange={dynamicRange}
        cursorFrequency={cursorFrequency}
        cursorLevel={cursorLevel}
        rendererLabel={rendererLabel}
      />

      <main className={`render-zone ${waterfallSweepHeld ? 'waterfall-sweep-held' : ''}`}>
        <SpectrogramCanvas
          fftSize={fftSize}
          binCount={displayBinCount}
          source={source}
          viewMode={viewMode}
          frequencyScale={frequencyScale}
          minDb={minDb}
          maxDb={maxDb}
          sampleRate={effectiveSampleRate}
          centerFrequencyHz={source === 'esp-sdr' ? espCenterHz(espControl) : source === 'rsp1' ? rsp1Hardware.centerFrequencyHz : null}
          paletteData={paletteData}
          zoomStart={zoomRange[0]}
          zoomEnd={zoomRange[1]}
          spectrumSplitRatio={spectrumSplitRatio}
          waterfallLinesPerSecond={waterfallLinesPerSecond}
          waterfallHistoryRows={waterfallGeometry.rows}
          waterfall3d={waterfall3d}
          onZoomChange={(start, end) => setZoomRange([start, end])}
          onWheelZoom={(anchor, delta) => setZoomRange(range => zoomFrequencyRange(range, anchor, delta))}
          onSpectrumSplitRatioChange={setSpectrumSplitRatio}
          onTuneFrequency={(frequencyHz) => setRsp1Hardware((control) => ({
            ...control,
            centerFrequencyHz: Math.min(RSP1_MAX_FREQUENCY_HZ, Math.max(RSP1_MIN_FREQUENCY_HZ, frequencyHz))
          }))}
          onWaterfallHoverChange={() => undefined}
          onWaterfallSweepChange={setWaterfallSweepHeld}
          onWaterfall3dOrbit={updateWaterfall3dCamera}
          onWaterfall3dZoom={zoomWaterfall3dCamera}
          onWaterfall3dReset={resetWaterfall3dCamera}
          onCursorXNormChange={handleCursorXNormChange}
          onRendererReady={handleRendererReady}
        />
      </main>
    </div>
    {emiOpen && <Suspense fallback={<div className="tx-layer">EMI Comparison…</div>}>
      <EmiComparison close={()=>setEmiOpen(false)} busy={running||starting} url={RSP1_BRIDGE_URL}/>
    </Suspense>}
    {monitorOpen && <div className="tx-layer"><Suspense fallback={<div className="tx-loading" role="status">Loading Channel Monitor…</div>}>
      <ChannelMonitor close={() => setMonitorOpen(false)} rxBusy={running || starting} />
    </Suspense></div>}
    {txMounted && <div className="tx-layer" hidden={!txOpen}>
      <Suspense fallback={<div className="tx-loading" role="status">Loading TX Lab…</div>}>
        <TxLabPanel receiverPort={source === 'esp-sdr' && running ? espControl.port : null}
          captureRx={captureForTxLab} close={closeTx} />
      </Suspense>
    </div>}
    </>
  );
}
