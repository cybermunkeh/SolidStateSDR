import { useEffect, useState } from 'react';
import type { EspCaptureInfo, EspCaptureResult } from '../sdr/EspDesktop';

function formatBytes(value: number): string {
  return `${(value / 1024 ** 2).toFixed(2)} MiB`;
}

export function EspHighSpeedCapture({ port, mhz, running }: { port: string; mhz: number; running: boolean }) {
  const [info, setInfo] = useState<EspCaptureInfo | null>(null);
  const [rate, setRate] = useState(80);
  const [samples, setSamples] = useState(16380);
  const [bursts, setBursts] = useState(1);
  const [mode, setMode] = useState<'sram' | 'psram'>('sram');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<EspCaptureResult | null>(null);
  const [received, setReceived] = useState<number | null>(null);
  const desktop = window.fosphorNative;
  useEffect(() => desktop?.onCaptureProgress(({ received }) => setReceived(received)), [desktop]);
  useEffect(() => { setInfo(null); setError(''); }, [port]);

  const segments = mode === 'sram' ? 1 : bursts;
  const maxBursts = info && samples > 0 ? Math.min(info.maxBursts, Math.floor(info.maxPayloadBytes / (4 * samples))) : 0;
  const valid = !!info && Number.isInteger(samples) && samples >= 256 && samples <= info.maxSamples &&
    Number.isInteger(segments) && (mode === 'sram' || (segments >= 2 && segments <= maxBursts));
  const bytes = samples * segments * 4;
  const durationMs = samples * segments / (rate * 1000);
  const enabled = !!desktop && !running && !busy;
  const started = result?.segments[0]?.startUs;
  const ended = result?.segments.at(-1)?.endUs;
  const elapsedMs = typeof started === 'number' && typeof ended === 'number' ? (ended - started) / 1000 : null;

  async function readInfo() {
    if (!desktop) return;
    setBusy(true); setError(''); setInfo(null);
    try { setInfo(await desktop.readCaptureInfo(port)); }
    catch (error) { setError(String(error)); }
    finally { setBusy(false); }
  }

  async function record() {
    if (!desktop || !enabled || !valid) return;
    setBusy(true); setError(''); setResult(null); setReceived(0);
    try { setResult(await desktop.capture({ port, mhz, rate, samples, bursts: segments })); }
    catch (error) { setError(String(error)); }
    finally { setBusy(false); setReceived(null); }
  }

  return <section className="settings-section esp-settings">
    <h2>High-speed I/Q recording</h2>
    <p className="settings-note">Stop live RX before recording. The ADC writes raw I/Q to SRAM before USB transfer. PSRAM mode stores separate bursts with timestamps and gap markers.</p>
    <button type="button" onClick={() => void readInfo()} disabled={!enabled}>Read hardware capabilities</button>
    <label><span>Recording mode</span><select value={mode} disabled={busy} onChange={e => {
      const next = e.target.value as typeof mode;
      setMode(next);
      if (next === 'psram' && bursts < 2) setBursts(Math.min(8, maxBursts));
    }}>
      <option value="sram">SRAM burst · contiguous</option>
      <option value="psram" disabled={maxBursts < 2}>PSRAM · segmented bursts</option>
    </select></label>
    <label><span>ADC sample rate · MS/s</span><select value={rate} disabled={busy} onChange={e => setRate(Number(e.target.value))}>
      <option value={16}>16 MS/s</option><option value={40}>40 MS/s</option><option value={80}>80 MS/s</option>
    </select></label>
    <label><span>Samples per burst</span><input type="number" min={256} max={info?.maxSamples ?? 16380} step={1} value={samples}
      disabled={busy} onChange={e => setSamples(Number(e.target.value))} /></label>
    {mode === 'psram' && <label><span>Bursts · max {maxBursts}</span><input type="number" min={2} max={maxBursts} step={1} value={bursts}
      disabled={busy} onChange={e => setBursts(Number(e.target.value))} /></label>}
    <dl className="timebase-readout">
      <div><dt>Samples to record</dt><dd>{(samples * segments).toLocaleString()}</dd></div>
      <div><dt>Sampled duration</dt><dd>{durationMs.toFixed(4)} ms</dd></div>
      <div><dt>Raw buffer size</dt><dd>{formatBytes(bytes)}</dd></div>
      {info?.extended && <>
        <div><dt>ADC SRAM reserved</dt><dd>{formatBytes(info.sramBytes)}</dd></div>
        <div><dt>Internal heap free</dt><dd>{formatBytes(info.internalFree)}</dd></div>
        <div><dt>PSRAM used / total</dt><dd>{formatBytes(info.psramBytes - info.psramFree)} / {formatBytes(info.psramBytes)}</dd></div>
        <div><dt>Max PSRAM payload</dt><dd>{formatBytes(info.maxPayloadBytes)}</dd></div>
        <div><dt>Device recording buffer</dt><dd>{formatBytes(info.bufferedBytes)}</dd></div>
      </>}
      <div><dt>Signal bandwidth</dt><dd>Analog filter dependent</dd></div>
      <div><dt>USB transport</dt><dd>File transfer after capture</dd></div>
    </dl>
    {info && !info.extended && <p className="settings-note">This firmware supports raw SRAM bursts. PSRAM recording and memory counters require HSRX1.</p>}
    <button type="button" disabled={!enabled || !valid} onClick={() => void record()}>Record and save raw I/Q</button>
    {received !== null && <label><span>USB download · {received.toLocaleString()} / {bytes.toLocaleString()} bytes</span><progress max={bytes} value={received} /></label>}
    {error && <output className="esp-readout" role="alert">{error}</output>}
    {result && <output className="esp-readout" role="status">
      Saved {result.samples.toLocaleString()} samples at {result.adcRateHz.toLocaleString()} S/s, CRC verified.{'\n'}
      {result.discontinuities} discontinuities{result.discontinuities > 0 ? ' · exact missing-sample count unavailable' : ''}.{'\n'}
      {elapsedMs !== null && `Capture window ${elapsedMs.toFixed(3)} ms.\n`}
      {result.usbTimingIncludesCaptureAndCrc ? 'End-to-end' : 'USB download'} {result.usbBytesPerSecond ? `${(result.usbBytesPerSecond / 1e6).toFixed(2)} MB/s` : 'unmeasured'}.
      {result.copyUs > 0 && ` SRAM → PSRAM ${(result.bytes / result.copyUs).toFixed(2)} MB/s.`}{'\n'}{result.file}
    </output>}
  </section>;
}
