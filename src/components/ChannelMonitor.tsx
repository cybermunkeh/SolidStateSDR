import { useEffect, useRef, useState } from 'react';
import type { MonitorRow } from '../sdr/EspDesktop';

const CHANNELS = Array.from({ length: 79 }, (_, ch) => ch);
const BIN_MS = 250, HISTORY = 240;
type Channel = { mean: number; peak: number; max: number; observations: number; active: number };
type Meter = { stats: Array<Channel | undefined>; heat: Map<number, Float32Array>; timeMs: number };
const empty = (): Meter => ({ stats: [], heat: new Map(), timeMs: 0 });
const heightFor = (db: number) => Math.min(1, Math.max(0, (db + 120) / 120));

export function updateMonitor(previous: Meter, rows: MonitorRow[], threshold: number): Meter {
  const stats = previous.stats.slice();
  const heat = new Map(previous.heat);
  const copied = new Set<number>();
  let timeMs = previous.timeMs;
  for (const row of rows) {
    if (!Number.isInteger(row.channel) || row.channel < 0 || row.channel > 78 ||
        ![row.timeMs, row.mean, row.peak].every(Number.isFinite) || row.timeMs < 0) continue;
    const old = stats[row.channel];
    stats[row.channel] = { mean: row.mean, peak: row.peak, max: Math.max(old?.max ?? -Infinity, row.peak),
      observations: (old?.observations ?? 0) + 1, active: (old?.active ?? 0) + Number(row.peak >= threshold) };
    const bucket = Math.floor(row.timeMs / BIN_MS);
    if (!copied.has(bucket)) {
      heat.set(bucket, heat.get(bucket)?.slice() ?? new Float32Array(79).fill(Number.NaN));
      copied.add(bucket);
    }
    const line = heat.get(bucket)!;
    line[row.channel] = Number.isFinite(line[row.channel]) ? Math.max(line[row.channel], row.peak) : row.peak;
    timeMs = Math.max(timeMs, row.timeMs);
  }
  for (const key of heat.keys()) if (key < Math.floor(timeMs / BIN_MS) - HISTORY + 1) heat.delete(key);
  return { stats, heat, timeMs };
}

export default function ChannelMonitor({ close, rxBusy }: { close: () => void; rxBusy: boolean }) {
  const api = window.fosphorNative;
  const [selected, setSelected] = useState(0);
  const [mode, setMode] = useState('all');
  const [interval, setIntervalValue] = useState(25);
  const [threshold, setThreshold] = useState(-63);
  const [active, setActive] = useState(false);
  const [error, setError] = useState('');
  const [meter, setMeter] = useState<Meter>(empty);
  const appliedThreshold = useRef(threshold);
  const heatmap = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const dispose = api?.onMonitor(event => {
      const rows = event.rows;
      if (rows?.length) {
        const gate = appliedThreshold.current;
        setMeter(old => updateMonitor(old, rows, gate));
      }
      if (event.done) { setActive(false); if (event.error) setError(event.error); }
    });
    return () => { dispose?.(); void api?.stopMonitor().catch(() => undefined); };
  }, [api]);

  useEffect(() => {
    const ctx = heatmap.current?.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#09141c';
    ctx.fillRect(0, 0, 79, HISTORY);
    const newest = Math.floor(meter.timeMs / BIN_MS);
    for (const [bucket, row] of meter.heat) {
      for (let ch = 0; ch < row.length; ch++) {
        if (!Number.isFinite(row[ch])) continue;
        const level = heightFor(row[ch]);
        ctx.fillStyle = `hsl(${210 - 170 * level} 85% ${15 + 50 * level}%)`;
        ctx.fillRect(ch, newest - bucket, 1, 1);
      }
    }
  }, [meter.heat, meter.timeMs]);

  const start = async () => {
    if (!api || active || rxBusy || !Number.isInteger(interval) || interval < 10 || interval > 2000 ||
        !Number.isFinite(threshold) || threshold < -120 || threshold > 0) return;
    appliedThreshold.current = threshold;
    setMeter(empty()); setError(''); setActive(true);
    try { await api.startMonitor(mode === 'all' ? CHANNELS : [selected], interval); }
    catch (e) { setActive(false); setError(String(e)); }
  };
  const selectedStats = meter.stats[selected];
  return <section className="tx-lab" id="channel-monitor" aria-labelledby="channel-monitor-title">
    <header className="tx-lab-top"><div><h1 id="channel-monitor-title">Bluetooth Classic Channel Monitor</h1>
      <p>Passive RF energy · 2402–2480 MHz · activity is not a Bluetooth classification.</p></div>
      <button type="button" onClick={close}>Return to RX</button></header>
    <section className="tx-card">
      <h2>Zephyr · native WinUSB</h2>
      <div className="tx-fields">
        <label>Scan mode<select value={mode} disabled={active} onChange={e => setMode(e.target.value)}>
          <option value="all">Cycle all 79 channels</option><option value="one">Selected channel only</option>
        </select></label>
        <label>Channel<select value={selected} disabled={active && mode === 'one'} onChange={e => setSelected(Number(e.target.value))}>
          {CHANNELS.map(ch => <option key={ch} value={ch}>{ch} · {2402 + ch} MHz</option>)}
        </select></label>
        <label>Minimum channel interval · ms<input type="number" min={10} max={2000} disabled={active}
          value={Number.isFinite(interval) ? interval : ''} onChange={e => setIntervalValue(e.target.valueAsNumber)} /></label>
        <label>Activity threshold · dBFS<input type="number" min={-120} max={0} disabled={active}
          value={Number.isFinite(threshold) ? threshold : ''} onChange={e => setThreshold(e.target.valueAsNumber)} /></label>
        <button type="button" disabled={!api || rxBusy || active || !Number.isInteger(interval) || interval < 10 || interval > 2000 ||
          !Number.isFinite(threshold) || threshold < -120 || threshold > 0} onClick={() => void start()}>Start monitor</button>
        <button type="button" disabled={!active} onClick={() => void api?.stopMonitor().catch(e => setError(String(e)))}>Stop monitor</button>
      </div>
      <p>On-chip 512-point FFT · 16 MS/s · 1 MHz measurement band · fixed gain index 20. Occupancy is the fraction of measured snapshots over threshold, not continuous airtime.</p>
      {!api && <p>Open the SolidStateSDR desktop app for WinUSB.</p>}
      {rxBusy && <p>Stop normal RX before starting the monitor.</p>}
      {error && <p role="alert" className="tx-error">{error}</p>}
      <p role="status">{active ? 'Monitoring' : 'Stopped'} · {meter.stats.filter(Boolean).length} channels measured</p>
    </section>
    <section className="tx-card">
      <h2>Channel level &amp; max-hold</h2>
      <svg viewBox="0 0 790 120" width="100%" height="150" role="img" aria-label="Measured mean RF power and max hold by channel">
        <path d={`M0 ${120 * (1 - heightFor(appliedThreshold.current))}H790`} stroke="#78939c" strokeDasharray="4 4" />
        {meter.stats.map((s, ch) => s && <g key={ch}><rect x={ch * 10 + 1} width={8} y={120 * (1 - heightFor(s.mean))} height={120 * heightFor(s.mean)}
          fill={s.peak >= appliedThreshold.current ? '#f0a755' : '#57c6cc'} />
          <path d={`M${ch * 10 + 1} ${120 * (1 - heightFor(s.max))}h8`} stroke="#e7faff" /></g>)}
        <rect x={selected * 10} y={0} width={10} height={120} fill="none" stroke="#7eaafa" />
      </svg>
      <p>Ch 0 (2402 MHz) → Ch 78 (2480 MHz) · bars: mean · ticks: max-hold · dashed: activity threshold.</p>
      <p>{selectedStats ? `Ch ${selected}: mean ${selectedStats.mean.toFixed(1)} dBFS · peak ${selectedStats.peak.toFixed(1)} dBFS · max ${selectedStats.max.toFixed(1)} dBFS · occupancy ${(100 * selectedStats.active / selectedStats.observations).toFixed(1)}% (${selectedStats.active}/${selectedStats.observations})` : `Ch ${selected}: not measured yet`}</p>
    </section>
    <section className="tx-card">
      <h2>Activity history · last 60 seconds</h2>
      <canvas ref={heatmap} width={79} height={HISTORY} role="img" aria-label="RF peak power heatmap: newest snapshots at the top, frequency increases left to right"
        style={{ width: '100%', height: 240, imageRendering: 'pixelated' }} />
      <p>Top: latest · 250 ms per row · dark gaps: not measured.</p>
    </section>
  </section>;
}
