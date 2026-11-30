import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_WAVEFORM, MAX_IQ_SAMPLES, MODULATIONS, decodeCapture, encodeCf32,
  generateWaveform, isKeyed, signalSpectrum, type Comparison, type WaveformSettings
} from '../dsp/TxLab';
import { capabilityStatus, discoverEspDevices, type EspDevice } from '../sdr/EspTxDiscovery';
import type { EspStagingResult } from '../sdr/EspDesktop';

interface Props {
  receiverPort: string | null;
  captureRx: (rate: number) => Promise<Float32Array>;
  close: () => void;
}

function download(name: string, data: BlobPart, mime: string) {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function Plot({ kind, label, iq, spectrum, rate }: {
  kind: 'spectrum' | 'constellation' | 'time'; label: string;
  iq: Float32Array; spectrum: Float32Array; rate: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const surface = canvas.current;
    const context = surface?.getContext('2d');
    if (!surface || !context) return;
    const left = 42, bottom = 137, right = 415, top = 14;
    const width = right - left, height = bottom - top;
    context.clearRect(0, 0, surface.width, surface.height);
    context.fillStyle = '#070e13'; context.fillRect(0, 0, surface.width, surface.height);
    context.font = '10px Consolas, monospace';
    context.fillStyle = '#9eb1bd';
    context.strokeStyle = '#25404a';
    for (let tick = 0; tick <= 4; tick++) {
      const y = top + height * tick / 4, x = left + width * tick / 4;
      context.beginPath(); context.moveTo(left, y); context.lineTo(right, y); context.stroke();
      context.beginPath(); context.moveTo(x, top); context.lineTo(x, bottom); context.stroke();
    }
    const series = (length: number, value: (index: number) => number, color: string) => {
      context.strokeStyle = color; context.beginPath();
      for (let n = 0; n < length; n++) {
        const x = left + width * n / (length - 1);
        const y = bottom - height * Math.min(1, Math.max(0, value(n)));
        if (n === 0) context.moveTo(x, y); else context.lineTo(x, y);
      }
      context.stroke();
    };
    if (kind === 'spectrum') {
      context.fillText('0 dBFS', 3, top + 3);
      context.fillText('−100', 5, bottom);
      context.fillText(`−${rate / 2000} kHz`, left, 151);
      context.fillText('0', left + width / 2, 151);
      context.textAlign = 'right'; context.fillText(`+${rate / 2000} kHz`, right, 151); context.textAlign = 'left';
      series(spectrum.length, n => (100 + spectrum[n]) / 100, '#68dcf2');
    } else if (kind === 'constellation') {
      const side = height;
      const center = left + width / 2, middle = (top + bottom) / 2;
      context.fillText('Q', center - side / 2 - 14, top + 8);
      context.fillText('I', center + side / 2 + 11, middle + 3);
      context.strokeStyle = '#597780'; context.strokeRect(center - side / 2, top, side, side);
      context.fillStyle = '#66eacf';
      for (let n = 0; n < iq.length / 2; n += Math.max(1, Math.floor(iq.length / 4096))) {
        context.fillRect(center + iq[n * 2] * side / 2 - 1, middle - iq[n * 2 + 1] * side / 2 - 1, 2, 2);
      }
    } else {
      const length = Math.min(iq.length / 2, 512);
      context.fillText('+1', 17, top + 3); context.fillText('−1', 17, bottom);
      context.fillText('0 ms', left, 151);
      context.fillText(`${((length - 1) * 1000 / rate).toFixed(2)} ms`, right - 65, 151);
      series(length, n => (iq[n * 2] + 1) / 2, '#68dcf2');
      series(length, n => (iq[n * 2 + 1] + 1) / 2, '#ffbe76');
    }
  }, [iq, kind, rate, spectrum]);
  return <figure><figcaption>{label}</figcaption><canvas width={424} height={158} ref={canvas} role="img" aria-label={label} /></figure>;
}

function NumberControl({ label, value, update, min, max, step = 1 }: {
  label: string; value: number; update: (value: number) => void; min: number; max: number; step?: number;
}) {
  return <label>{label}<input type="number" min={min} max={max} step={step} value={Number.isFinite(value) ? value : ''}
    onChange={event => update(event.target.valueAsNumber)} /></label>;
}

export default function TxLabPanel({ receiverPort, captureRx, close }: Props) {
  const [config, setConfig] = useState(DEFAULT_WAVEFORM);
  const [frequencyMHz, setFrequencyMHz] = useState(2442);
  const [devices, setDevices] = useState<EspDevice[]>([]);
  const [transmitterPort, setTransmitterPort] = useState('');
  const [scanStatus, setScanStatus] = useState('Scanning…');
  const [format, setFormat] = useState<'cf32' | 'cs8' | 'esp-cap16'>('cf32');
  const [rxRate, setRxRate] = useState(NaN);
  const [result, setResult] = useState<Comparison | null>(null);
  const [measurement, setMeasurement] = useState('');
  const [measurementError, setMeasurementError] = useState('');
  const [busy, setBusy] = useState(false);
  const [staging, setStaging] = useState(false);
  const [staged, setStaged] = useState<EspStagingResult | null>(null);
  const [stageError, setStageError] = useState('');
  const [stageProgress, setStageProgress] = useState<{ received: number; expected: number } | null>(null);
  const [txMode, setTxMode] = useState(0);
  const [txMs, setTxMs] = useState(1000);
  const [txGain, setTxGain] = useState(0);
  const [rfConsent, setRfConsent] = useState(false);
  const [txPending, setTxPending] = useState(false);
  const [txMessage, setTxMessage] = useState('');
  const [txFile, setTxFile] = useState<File>();
  const txIntent = useRef(0);
  const scan = useRef<AbortController>();
  const workerRef = useRef<Worker>();
  const setField = <K extends keyof WaveformSettings>(name: K, value: WaveformSettings[K]) => {
    setConfig(current => ({ ...current, [name]: value }));
    setResult(null); setMeasurement(''); setMeasurementError('');
  };
  const refresh = useCallback(() => {
    scan.current?.abort();
    const controller = new AbortController();
    scan.current = controller;
    setScanStatus('Scanning…');
    void discoverEspDevices(controller.signal).then(devices => {
      if (controller.signal.aborted) return;
      setDevices(devices);
      setScanStatus(devices.length ? '' : 'No ESP-SDR device found over WinUSB or USB serial.');
      setTransmitterPort(previous => devices.some(d => d.port === previous && d.port !== receiverPort) ? previous
        : devices.find(d => d.port !== receiverPort && (d.labTx || d.info?.startsWith('S3SDR-TX ')))?.port ?? '');
    }, error => {
      if (!controller.signal.aborted) { setDevices([]); setTransmitterPort(''); setScanStatus(error.message); }
    });
  }, [receiverPort]);
  useEffect(() => {
    refresh();
    return () => { scan.current?.abort(); workerRef.current?.terminate(); };
  }, [refresh]);
  const preview = useMemo(() => {
    try {
      const iq = generateWaveform(config);
      return { iq, spectrum: signalSpectrum(iq, config.sampleRate) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }, [config]);
  const selected = devices.find(d => d.port === transmitterPort);
  const stagingDevice = selected ?? (devices.length === 1 ? devices[0] : undefined);
  const labReady = selected?.labTx === true && !receiverPort;
  const validTxRate = (txMode === 0 ? [15625, 31250, 62500, 125000, 250000] : [40000000, 80000000]).includes(config.sampleRate);
  const zephyrDevice = stagingDevice?.caps?.includes('ZEPHYR_WINUSB');
  const hasDeviceBuffer = stagingDevice?.caps?.split(' ').includes('HSPSRAM') === true;
  const canStage = !!window.fosphorNative && hasDeviceBuffer &&
    !receiverPort && !staging && !busy;
  useEffect(() => window.fosphorNative?.onCaptureProgress(setStageProgress), []);
  useEffect(() => () => {
    txIntent.current++;
    void window.fosphorNative?.stopTransmit().catch(() => {});
  }, []);
  const stopTransmit = () => {
    txIntent.current++;
    setRfConsent(false);
    void window.fosphorNative?.stopTransmit().catch(error => setTxMessage(String(error)));
  };
  const transmit = async (stagedOnly: boolean) => {
    const desktop = window.fosphorNative;
    if (!desktop || !labReady || txPending || !validTxRate || !rfConsent) return;
    setRfConsent(false);
    setTxPending(true);
    const intent = ++txIntent.current;
    setTxMessage(stagedOnly ? 'Uploading without HF…' : 'Starting manual TX session…');
    try {
      const max = txMode <= 1 ? 65520 : 16380;
      const iq = txFile ? decodeCapture(await txFile.arrayBuffer(), format) : preview.iq;
      if (!iq || iq.length / 2 > max) throw new Error(`The selected mode accepts up to ${max} complex samples.`);
      if (txFile && rxRate !== config.sampleRate) throw new Error('Set capture rate to the waveform rate. No resampling is performed.');
      if (txIntent.current !== intent) { setTxMessage('TX cancelled before start.'); return; }
      const result = await desktop.transmit({
        mode: txMode, frequencyHz: Math.round(frequencyMHz * 1e6), rate: config.sampleRate,
        duration: txMs, gain: txGain, stagedOnly, authorized: true
      }, encodeCf32(iq));
      setTxMessage(result.stagedBytes !== undefined ? `${result.stagedBytes} bytes verified; HF off.` : 'TX off.');
    } catch (err) {
      setTxMessage(err instanceof Error ? err.message : String(err));
    } finally { setTxPending(false); }
  };
  const stage = async (generate: boolean) => {
    if (!canStage || !stagingDevice || !window.fosphorNative) return;
    setStaging(true); setStaged(null); setStageError(''); setStageProgress(null);
    try {
      setStaged(await window.fosphorNative.stage({
        port: stagingDevice.port, rate: config.sampleRate, samples: config.samples, tone: config.toneHz, generate
      }));
    } catch (error) { setStageError(String(error)); }
    finally { setStaging(false); setStageProgress(null); }
  };
  const compare = async (name: string, source: () => Float32Array | Promise<Float32Array>) => {
    if (!preview.iq || busy) return;
    setMeasurement(name); setResult(null); setMeasurementError(''); setBusy(true);
    const reference = preview.iq;
    try {
      const received = await source();
      const radius = isKeyed(config.modulation) ? Math.ceil(config.sampleRate / config.symbolRate) : 4;
      const worker = new Worker(new URL('../dsp/TxLabWorker.ts', import.meta.url), { type: 'module' });
      workerRef.current = worker;
      const measured = await new Promise<Comparison>((resolve, reject) => {
        worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.result);
        worker.onerror = event => reject(new Error(event.message || 'Measurement worker failed.'));
        worker.postMessage({ reference, received, sampleRate: config.sampleRate, radius });
      });
      setResult(measured);
    } catch (error) {
      setMeasurementError(error instanceof Error ? error.message : String(error));
    } finally {
      workerRef.current?.terminate(); workerRef.current = undefined;
      setBusy(false);
    }
  };
  const fileSelected = async (file?: File) => {
    if (!file) return;
    await compare('RX file', async () => {
      if (rxRate !== config.sampleRate) throw new Error('Enter the capture’s actual sample rate. It must match the reference.');
      if (file.size > MAX_IQ_SAMPLES * (format === 'cf32' ? 8 : 2)) throw new Error('File exceeds 65536 complex samples.');
      return decodeCapture(await file.arrayBuffer(), format);
    });
  };
  const metric = (value: number | null, suffix: string) => value === null ? 'Unavailable' : `${value.toFixed(3)} ${suffix}`;
  const save = () => {
    if (!preview.iq) return;
    const base = `fosphor-${config.modulation.toLowerCase()}`;
    download(`${base}.cf32`, encodeCf32(preview.iq), 'application/octet-stream');
    download(`${base}.json`, JSON.stringify({
      format: 'cf32_le', layout: 'interleaved I,Q', ...config,
      referenceCenterHz: Number.isFinite(frequencyMHz) ? frequencyMHz * 1000000 : null
    }, null, 2), 'application/json');
  };

  return <section className="tx-lab" id="tx-panel" role="tabpanel" aria-labelledby="tx-tab">
    <header className="tx-lab-top"><div><h1>ESP32-S3 TX Lab</h1><p>Digital waveform generation and RX comparison</p></div>
      <button type="button" autoFocus aria-label="Return to RX" onClick={close}>Return to RX</button></header>
    <div className="tx-lab-grid">
      <section className="tx-card">
        <h2>Hardware</h2>
        <div className="tx-hardware">
          <label>RX session<input readOnly value={receiverPort ?? 'No active ESP receiver'} /></label>
          <label>TX device<select value={transmitterPort} onChange={e => setTransmitterPort(e.target.value)}>
            <option value="">Select a device</option>
            {devices.map(d => <option key={d.port} value={d.port} disabled={d.port === receiverPort}>{d.port} · {d.info ?? 'USB Serial/JTAG'}</option>)}
          </select></label>
          <button type="button" onClick={refresh} disabled={scanStatus === 'Scanning…'}>Scan devices</button>
        </div>
        {scanStatus && <p role="status">{scanStatus}</p>}
        <ul className="tx-device-list">{devices.map(d => <li key={d.port}>
          <strong>{d.port}</strong><span>{d.info ?? d.error ?? 'Probing'}{d.transport && ` · ${d.transport}`}</span>
          <span>{d.caps ?? ''}{d.version && <><br />{d.version}</>}</span></li>)}</ul>
        <p role="status">{capabilityStatus(selected ?? (devices.length === 1 ? devices[0] : undefined))}</p>
        <div className="tx-hardware">
          <label>Calibrated TX power<input disabled value="Unavailable" readOnly /></label>
          <fieldset disabled={!labReady || txPending}>
            <label>TX mode<select value={txMode} onChange={e => { setTxMode(+e.target.value); setRfConsent(false); }}>
              <option value={0}>USB I/Q streaming · DAC 40 MS/s</option>
              <option value={1}>Buffered · PSRAM</option>
              <option value={2}>Burst · one SRAM bank</option>
              <option value={3}>Loop · one SRAM bank</option>
            </select></label>
            <NumberControl label="TX limit · ms" value={txMs} update={setTxMs} min={1} max={60000} step={1} />
            <NumberControl label="TX gain index · not dBm" value={txGain} update={setTxGain} min={0} max={selected?.txGainMax ?? 17} step={1} />
            <label>Use recorded I/Q<input type="file" accept=".cf32,.cs8,.bin" onChange={e => {
              setTxFile(e.target.files?.[0]); setRfConsent(false);
            }} /></label>
            <label className="tx-check"><input type="checkbox" checked={rfConsent} onChange={e => setRfConsent(e.target.checked)} />
              Own or authorized waveform; shielded setup ready</label>
          </fieldset>
          <button type="button" disabled={!labReady || !rfConsent || txPending || !validTxRate}
            onClick={() => void transmit(false)}>TX Start</button>
          <button type="button" disabled={!txPending} onClick={stopTransmit}>TX Stop</button>
          <button type="button" disabled={!labReady || !rfConsent || txPending || !validTxRate || txMode === 0}
            onClick={() => void transmit(true)}>Verify upload without HF</button>
        </div>
        <p>Set the waveform rate to 40 or 80 MS/s for stored modes. For USB streaming use 15.625–250 kS/s.
          Select the recorded file format and rate under RX comparison when using a recording.</p>
        {txMessage && <p role="status">{txMessage}</p>}
        {zephyrDevice && <p>One ESP32-S3 operates half-duplex. Stop RX before switching to TX.</p>}
        <details>
          <summary>Legacy serial device buffer and generator</summary>
          <p>Preload raw bytes or generate a complex tone in PSRAM. Stop live RX first. The firmware keeps the DAC disabled.</p>
          <div className="tx-actions">
            <button type="button" disabled={!canStage} onClick={() => void stage(false)}>Preload waveform file</button>
            <button type="button" disabled={!canStage || config.modulation !== 'Tone' || config.samples > 16380 ||
              config.toneHz <= 0 || config.toneHz >= config.sampleRate / 2} onClick={() => void stage(true)}>Generate tone on device</button>
          </div>
          <p>Buffer sample rate follows the waveform setting. On-device generation uses Tone and 64–16380 samples.</p>
          {!hasDeviceBuffer && <p>{zephyrDevice ? 'Zephyr USB does not expose the device’s PSRAM for waveform staging.' : 'No usable device PSRAM reported.'}</p>}
          {stageProgress && <progress value={stageProgress.received} max={stageProgress.expected} aria-label="Waveform USB upload" />}
          {staging && <p role="status">Writing or verifying device memory…</p>}
          {stageError && <p role="alert" className="tx-error">{stageError}</p>}
          {staged && <p role="status">{staged.bytes.toLocaleString()} bytes staged at {staged.rate.toLocaleString()} S/s · CRC {staged.crc}
            {staged.usbBytesPerSecond && ` · USB ${(staged.usbBytesPerSecond / 1e6).toFixed(2)} MB/s`}</p>}
          <p>This legacy buffer does not support DAC playback.</p>
        </details>
      </section>
      <section className="tx-card">
        <h2>Waveform</h2>
        <fieldset disabled={busy} className="tx-fields">
          <label>Modulation<select value={config.modulation} onChange={e => setField('modulation', e.target.value as WaveformSettings['modulation'])}>{MODULATIONS.map(m => <option key={m}>{m}</option>)}</select></label>
          <NumberControl label="Reference centre · MHz" value={frequencyMHz} update={setFrequencyMHz} min={100} max={6000} step={0.001} />
          <NumberControl label="Sample rate · S/s" value={config.sampleRate} update={value => setField('sampleRate', value)} min={1000} max={80000000} />
          <NumberControl label="Complex samples" value={config.samples} update={value => setField('samples', value)} min={256} max={MAX_IQ_SAMPLES} />
          <NumberControl label="Amplitude · full scale" value={config.amplitude} update={value => setField('amplitude', value)} min={0.01} max={1} step={0.01} />
          {isKeyed(config.modulation)
            ? <NumberControl label="Symbol rate · Bd" value={config.symbolRate} update={value => setField('symbolRate', value)} min={1} max={Math.floor(config.sampleRate / 2)} />
            : <NumberControl label="Tone · Hz" value={config.toneHz} update={value => setField('toneHz', value)} min={0} max={Math.floor(config.sampleRate / 2)} />}
          {['FM', 'FSK'].includes(config.modulation) && <NumberControl label="Frequency deviation · Hz" value={config.deviationHz} update={value => setField('deviationHz', value)} min={0} max={Math.floor(config.sampleRate / 2)} />}
          <label>Occupied BW · 99% digital power<input readOnly value={preview.spectrum?.occupiedHz != null ? `${(preview.spectrum.occupiedHz / 1000).toFixed(2)} kHz` : 'Unavailable'} /></label>
        </fieldset>
        {preview.error && <p className="tx-error" role="alert">{preview.error}</p>}
        <div className="tx-actions">
          <button type="button" disabled={!preview.iq} onClick={save}>Save I/Q and metadata</button>
          <span>{preview.iq ? `${preview.iq.byteLength.toLocaleString()} bytes in digital buffer` : 'No valid waveform'}</span>
        </div>
      </section>
    </div>
    {preview.iq && preview.spectrum && <section className="tx-plots" aria-label="Digital waveform preview">
      <Plot kind="spectrum" label="TX spectrum · digital" rate={config.sampleRate} iq={preview.iq} spectrum={preview.spectrum.db} />
      <Plot kind="constellation" label="I/Q constellation · digital" rate={config.sampleRate} iq={preview.iq} spectrum={preview.spectrum.db} />
      <Plot kind="time" label="Time domain · I (cyan), Q (amber)" rate={config.sampleRate} iq={preview.iq} spectrum={preview.spectrum.db} />
    </section>}
    <section className="tx-card">
      <h2>Compare I/Q</h2>
      <div className="tx-actions">
        <button type="button" disabled={busy || !preview.iq} onClick={() => void compare('Digital loopback', () => decodeCapture(encodeCf32(preview.iq!), 'cf32'))}>Digital loopback</button>
        <button type="button" disabled={busy || !preview.iq || !receiverPort} onClick={() => void compare(`RX capture · ${receiverPort}`, () => captureRx(config.sampleRate))}>Compare ESP RX capture</button>
      </div>
      <div className="tx-fields">
        <label>RX file format<select value={format} onChange={e => setFormat(e.target.value as typeof format)}><option value="cf32">Float32 LE (CF32)</option><option value="cs8">Signed 8-bit I/Q</option><option value="esp-cap16">ESP CAP16 (I/−Q)</option></select></label>
        <NumberControl label="RX file sample rate · S/s" value={rxRate} update={setRxRate} min={1000} max={80000000} />
        <label>Compare RX file<input type="file" disabled={busy || !preview.iq} onChange={e => { void fileSelected(e.target.files?.[0]); e.target.value = ''; }} /></label>
      </div>
      {busy && <p role="status">Comparing {measurement}…</p>}
      {measurementError && <p className="tx-error" role="alert">{measurementError}</p>}
      {result && <div aria-label="Measurement result">
        <p>{measurement} · {result.overlap.toLocaleString()} overlapping samples</p>
        <dl className="tx-metrics">
          <div><dt>Complex correlation peak</dt><dd>{result.correlation.toFixed(5)}</dd></div>
          <div><dt>Relative alignment</dt><dd>{result.ambiguous || result.correlation < .35 ? 'Ambiguous or weak' : `${result.lag} samples`}</dd></div>
          <div><dt>Frequency offset</dt><dd>{metric(result.frequencyOffsetHz, 'Hz')}</dd></div>
          <div><dt>Phase drift over overlap</dt><dd>{metric(result.phaseDriftDeg, '°')}</dd></div>
          <div><dt>Residual phase error RMS</dt><dd>{metric(result.phaseErrorDeg, '°')}</dd></div>
          <div><dt>Aligned waveform EVM RMS</dt><dd>{metric(result.evmPercent, '%')}</dd></div>
        </dl>
      </div>}
      <p>Use a matching reference and sample rate. EVM and phase error are calculated after fitting gain and linear phase. Hardware latency requires a shared trigger or clock reference. Phase coherence requires a separate RF measurement.</p>
    </section>
  </section>;
}
