import { useEffect, useRef, useState } from 'react';
import { BLE_CHANNELS, BLE_MAX_SAMPLES, bleSampleBytes, type BleAdvertisement, type BleChannel, type BleIqFormat } from '../dsp/BleAdvertising';

export function BleDecoder(): JSX.Element {
  const [file, setFile] = useState<File | null>(null);
  const [channel, setChannel] = useState<BleChannel>(37);
  const [format, setFormat] = useState<BleIqFormat>('iq32');
  const [rate, setRate] = useState(16);
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<BleAdvertisement[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<Worker | null>(null);
  useEffect(() => () => { active.current?.terminate(); active.current = null; }, []);

  const decode = async () => {
    if (!file || active.current) return;
    setError(''); setResult(null);
    if (!file.size || file.size > BLE_MAX_SAMPLES * bleSampleBytes[format]) {
      setError('Choose a nonempty file with at most 2,097,152 complex samples.');
      return;
    }
    let worker: Worker | undefined;
    try {
      worker = new Worker(new URL('../dsp/BleAdvertisingWorker.ts', import.meta.url), { type: 'module' });
      active.current = worker;
      setBusy(true);
      const current = worker;
      const finish = (packets: BleAdvertisement[] | null, message: string) => {
        if (active.current !== current) return;
        current.terminate(); active.current = null;
        setResult(packets); setError(message); setBusy(false);
      };
      worker.onmessage = ({ data }) => finish(data.packets ?? null, data.error ?? '');
      worker.onerror = () => finish(null, 'The BLE decoder worker failed.');
      const samples = await file.arrayBuffer();
      if (active.current === worker) worker.postMessage([samples, format, rate * 1e6, channel, offset * 1000], [samples]);
    } catch (reason) {
      if (worker && active.current !== worker) return;
      worker?.terminate(); active.current = null;
      setBusy(false); setError(String(reason));
    }
  };

  return <section className="settings-section">
    <h2>Bluetooth LE · GFSK decoder</h2>
    <details className="advanced-group">
      <summary>Decode I/Q file · passive</summary>
      <p className="settings-note">Offline LE 1M advertising. Use a contiguous I/Q recording centered on the selected channel. For hardware reception use Bluetooth LE · live decoder.</p>
      <label><span>Advertising channel</span><select disabled={busy} value={channel} onChange={e => setChannel(Number(e.target.value) as BleChannel)}>
        {([37, 38, 39] as const).map(ch => <option key={ch} value={ch}>{ch} · {BLE_CHANNELS[ch]} MHz</option>)}
      </select></label>
      <label><span>Capture format</span><select disabled={busy} value={format} onChange={e => setFormat(e.target.value as BleIqFormat)}>
        <option value="iq32">ESP raw words · IQ32</option><option value="cs8">Signed I/Q · CS8 / CAP16</option><option value="cf32">Float I/Q · CF32 LE</option>
      </select></label>
      <label><span>Capture rate · MS/s</span><input disabled={busy} type="number" min={2} max={80} step={1} value={Number.isFinite(rate) ? rate : ''} onChange={e => setRate(e.target.valueAsNumber)} /></label>
      <label><span>Residual I/Q offset · kHz</span><input disabled={busy} type="number" min={-400} max={400} value={Number.isFinite(offset) ? offset : ''} onChange={e => setOffset(e.target.valueAsNumber)} /></label>
      <label><span>I/Q recording</span><input disabled={busy} type="file" accept=".iq32,.cf32,.cs8,.bin" onChange={e => { setFile(e.target.files?.[0] ?? null); setResult(null); setError(''); }} /></label>
      <button type="button" disabled={busy || !file} onClick={() => void decode()}>{busy ? 'Decoding…' : 'Decode BLE advertising'}</button>
      {error && <p role="alert">{error}</p>}
      {result && <p role="status">{result.length === 200 ? 'Showing the first 200' : result.length} CRC-valid packets.</p>}
      {result && result.length > 0 && <ul>{result.map(packet =>
        <li key={packet.sample}><strong>{packet.type}</strong> · {packet.address} ({packet.randomAddress ? 'random' : 'public'})<br />
          <span>Sample {packet.sample}</span> · <code>{packet.payloadHex || 'No data'}</code>
        </li>)}</ul>}
    </details>
  </section>;
}
