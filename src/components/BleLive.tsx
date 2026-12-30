import { useEffect, useRef, useState } from 'react';
import { BLE_CHANNELS, type BleAdvertisement, type BleChannel } from '../dsp/BleAdvertising';

const CAPTURE_SAMPLES = 16380;
export const BLE_BURST_COMMAND = `CAP16 ${CAPTURE_SAMPLES} 6`;

export function BleLive({ enabled, tunedMhz, tune, capture }: {
  enabled: boolean;
  tunedMhz: number | null;
  tune: (mhz: number) => void;
  capture: () => Promise<string | undefined>;
}): JSX.Element {
  const [channel, setChannel] = useState<BleChannel>(37);
  const [protocol, setProtocol] = useState<'ble' | 'classic'>('ble');
  const [classicChannel, setClassicChannel] = useState(0);
  const [live, setLive] = useState(false);
  const [captures, setCaptures] = useState(0);
  type Hit = Pick<BleAdvertisement, 'sample' | 'type'> & Partial<Pick<BleAdvertisement, 'address' | 'payloadHex'>>;
  const [packets, setPackets] = useState<Array<Hit & { id: string }>>([]);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const workerRef = useRef<Worker | null>(null);
  const generation = useRef(0);
  const frequency = protocol === 'classic' ? 2402 + classicChannel : BLE_CHANNELS[channel];
  const tuned = tunedMhz === frequency;
  const stop = () => { generation.current++; setLive(false); };
  useEffect(() => {
    if (!enabled || !tuned) {
      generation.current++;
      setLive(false);
    }
  }, [enabled, tuned]);
  useEffect(() => () => { generation.current++; workerRef.current?.terminate(); }, []);

  const start = async () => {
    if (!enabled || !tuned || workerRef.current) return;
    const token = ++generation.current;
    const worker = new Worker(new URL('../dsp/BleAdvertisingWorker.ts', import.meta.url), { type: 'module' });
    workerRef.current = worker;
    setError(''); setCaptures(0); setPackets([]); setLive(true); setPending(true);
    try {
      let completed = 0;
      while (generation.current === token) {
        const hex = await capture();
        if (generation.current !== token) break;
        if (!hex || hex.length !== CAPTURE_SAMPLES * 4 || !/^[0-9a-f]+$/i.test(hex))
          throw new Error('ESP returned an incomplete I/Q burst.');
        const bytes = new Uint8Array(hex.length / 2);
        for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
        const decoded = await new Promise<Hit[]>((resolve, reject) => {
          worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.packets);
          worker.onerror = () => reject(new Error('BLE decoder worker failed.'));
          worker.postMessage(protocol === 'classic' ? ['classic', bytes.buffer, 16e6]
            : [bytes.buffer, 'cs8', 16e6, channel], [bytes.buffer]);
        });
        if (generation.current !== token) break;
        const burst = ++completed;
        setCaptures(burst);
        if (decoded.length) setPackets(old => [...decoded.map(packet => ({ ...packet, id: `${burst}:${packet.sample}` })), ...old].slice(0, 40));
        await new Promise(resolve => setTimeout(resolve, 120));
      }
    } catch (reason) {
      if (generation.current === token) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (workerRef.current === worker) { worker.terminate(); workerRef.current = null; }
      setLive(false); setPending(false);
    }
  };

  return <details className="advanced-group" onToggle={event => { if (!event.currentTarget.open) stop(); }}>
    <summary>Bluetooth Live · ESP-SDR Legacy</summary>
    <p className="settings-note">Passive reception from repeated 16 MS/s bursts. The waterfall pauses during each burst; signals between bursts can be missed.</p>
    <label><span>Protocol</span><select value={protocol} disabled={pending} onChange={event => {
      setProtocol(event.target.value as 'ble' | 'classic'); setPackets([]); setCaptures(0); setError('');
    }}><option value="ble">BLE LE 1M advertising</option><option value="classic">Bluetooth Classic · passive inquiry</option></select></label>
    {protocol === 'classic' ? <>
      <label><span>Classic channel</span><select value={classicChannel} disabled={pending} onChange={event => setClassicChannel(Number(event.target.value))}>
        {Array.from({ length: 79 }, (_, ch) => <option key={ch} value={ch}>{ch} · {2402 + ch} MHz</option>)}
      </select></label>
      <p className="settings-note">One channel at a time. Detects General Inquiry Access Codes, not device addresses, FHS payloads or connected traffic. Does not transmit inquiry requests.</p>
    </> :
    <label><span>Live channel</span><select value={channel} disabled={pending} onChange={event => setChannel(Number(event.target.value) as BleChannel)}>
      {([37, 38, 39] as const).map(ch => <option key={ch} value={ch}>{ch} · {BLE_CHANNELS[ch]} MHz</option>)}
    </select></label>}
    {!enabled && <p className="settings-note">Select ESP-SDR · Legacy with native USB and start RX.</p>}
    <button type="button" disabled={!enabled || pending || tuned} onClick={() => tune(frequency)}>Tune Bluetooth channel</button>
    <button type="button" disabled={!enabled || !tuned || pending} onClick={() => void start()}>Start Bluetooth Live</button>
    <button type="button" disabled={!live} onClick={stop}>Stop Bluetooth Live</button>
    <p role="status">{live ? 'Listening' : pending ? 'Stopping' : 'Stopped'} · {captures} bursts checked · {packets.length} recent {protocol === 'classic' ? 'inquiry hits' : 'packets'}</p>
    {error && <p role="alert">{error}</p>}
    {packets.length > 0 && <ul>{packets.map(packet => <li key={packet.id}>{packet.type}{packet.address
      ? <> · {packet.address}<br /><code>{packet.payloadHex || 'No data'}</code></>
      : <> · sample {packet.sample}</>}</li>)}</ul>}
  </details>;
}
