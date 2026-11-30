import { useState } from 'react';
import { EspSdrControl, EspSdrEvent } from '../types';
import { espDisplayRate } from '../sdr/EspSdrCapabilities';

interface Props {
  control: EspSdrControl;
  patch: (value: Partial<EspSdrControl>) => void;
  connected: boolean;
  device: Record<string, string>;
  telemetry: Record<string, string>;
  request: (command: string) => Promise<EspSdrEvent>;
}
function Choice({ label, value, options, change, disabled = false }: {
  label: string; value: number; options: Array<[number, string]>; change: (value: number) => void; disabled?: boolean;
}): JSX.Element {
  return <label><span>{label}</span><select aria-label={label} value={value} disabled={disabled} onChange={e => change(Number(e.target.value))}>{options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}</select></label>;
}
function download(name: string, value: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([value], { type }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function EspSdrSettings({ control: c, patch, connected, device, telemetry, request }: Props): JSX.Element {
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [capture, setCapture] = useState<EspSdrEvent | null>(null);
  const [format, setFormat] = useState('CAP16'), [samples, setSamples] = useState(4096), [repeats, setRepeats] = useState(4);
  const [units, setUnits] = useState(3), [recordMs, setRecordMs] = useState(500);
  const [query, setQuery] = useState('GAIN?');
  const [expert, setExpert] = useState(false);
  const run = async (command: string): Promise<void> => {
    setBusy(true); setMessage('Working…');
    try { const result = await request(command); setMessage(result.reply); if (result.payloadHex) setCapture(result); }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  const code = c.sampleRate === 16000000 ? 6 : c.sampleRate === 40000000 ? 1 : 0;
  const pins = (device['GPIO?'] ?? '').matchAll(/(\d+):([Z01])/g);
  const stats = (telemetry.SPS1 ?? '').split(' ').map(Number);
  const hasStats = Boolean(telemetry.SPS1) && c.mode !== 'iq';
  let profiles: number[][] = [];
  try { profiles = JSON.parse((device['SPECINFO?'] ?? '').replace(/^SPECINFO /, '')).profiles ?? []; } catch { /* Not connected yet. */ }
  const profile = profiles.find(p => p[0] === c.sampleRate && p[2] === c.bins);
  const captureBytes = (capture?.payloadHex?.length ?? 0) / 2;
  const unavailable = !connected || busy;
  return <>
    <section className="settings-section esp-settings">
      <h2>ESP receiver</h2>
      <Choice label="Analog bandwidth" value={c.bandwidthMhz ?? 0} disabled={(c.lpfCode ?? -1) >= 0} options={[[0, 'Wide open'], ...Array.from({ length: 57 }, (_, i): [number, string] => [i + 13, `${i + 13} MHz · approximate`])]} change={bandwidthMhz => patch({ bandwidthMhz, lpfCode: -1 })} />
      <label><span>Fine LO offset · kHz</span><input aria-label="Fine LO offset kHz" type="number" min={-1000} max={1000} step={1} value={c.offsetKhz ?? 0} onChange={e => { const offsetKhz = Number(e.target.value); if (Number.isInteger(offsetKhz) && Math.abs(offsetKhz) <= 1000) patch({ offsetKhz }); }} /></label>
      <Choice label="DC correction" value={c.dcMode ?? 1} disabled={c.mode === 'iq'} options={[[1, 'Slow tracker · default'], [0, 'Per-FFT mean removal']]} change={dcMode => patch({ dcMode })} />
      <p className="settings-note">DC here applies to the on-device FFT. Both modes correct the centre; neither means off. IQ uses the separate native DSP blocker. Slow tracking can suppress a stationary centre signal. Gain indices are PHY entries, not dB. AGC can clip on strong continuous signals.</p>
      <Choice label="Dual-core processing" value={c.dualMode ?? 1} options={[[1, 'Both cores · core 0 assists'], [2, 'Core 1 only'], [0, 'Core 0 only']]} change={dualMode => patch({ dualMode })} />
      <div className="settings-derived"><span>Hardware state</span><strong>{device['DUAL?'] ?? 'Read on Start'}</strong></div>
      <label className="settings-check"><input type="checkbox" checked={expert} onChange={e => { setExpert(e.target.checked); if (!e.target.checked) patch({ lpfCode: -1 }); }} /><span>Expert LPF register control</span></label>
      {expert && <Choice label="LPF capacitor code" value={c.lpfCode ?? -1} options={[[-1, 'Use analog bandwidth control'], ...Array.from({ length: 64 }, (_, i): [number, string] => [i, `Code ${i}`])]} change={lpfCode => patch({ lpfCode })} />}
      <p className="settings-note">LO accepts 100–6000 MHz; actual PLL/RF range is limited. The normal band is around 2.4 GHz. No reliable lock indicator is provided by this firmware.</p>
    </section>
    <section className="settings-section esp-settings">
      <h2>ESP spectrum</h2>
      <Choice label="Power detector" value={c.detector ?? 0} disabled={c.mode === 'iq'} options={[[0, 'Mean power'], [1, 'Maximum power']]} change={detector => patch({ detector })} />
      <Choice label="Capture interval" value={c.durationMs ?? 500} options={[[0, 'Continuous · stop on control change'], [100, '100 ms'], [250, '250 ms'], [500, '500 ms'], [1000, '1000 ms']]} change={durationMs => patch({ durationMs })} />
      <label className="settings-check"><input type="checkbox" checked={c.telemetry !== false} disabled={c.mode === 'iq'} onChange={e => patch({ telemetry: e.target.checked })} /><span>Processing telemetry</span></label>
      {profile && c.mode !== 'iq' && <button type="button" onClick={() => patch({ stride: profile[3], unitsPerFrame: profile[4] })}>Use advertised spectrum profile</button>}
      <details className="advanced-group"><summary>Legacy firmware pacing</summary>
        <label><span>Stride · 1–64</span><input type="number" min={1} max={64} value={c.stride ?? 1} onChange={e => { const stride = Number(e.target.value); if (Number.isInteger(stride) && stride >= 1 && stride <= 64) patch({ stride }); }} /></label>
        <label><span>Units per frame · 1–1000</span><input type="number" min={1} max={1000} value={c.unitsPerFrame ?? 1} onChange={e => { const unitsPerFrame = Number(e.target.value); if (Number.isInteger(unitsPerFrame) && unitsPerFrame >= 1 && unitsPerFrame <= 1000) patch({ unitsPerFrame }); }} /></label>
        <p className="settings-note">Compatibility parameters: newer firmware may process as much as transport permits instead of enforcing these limits. The host display stays at 50 rows/s.</p>
      </details>
    </section>
    <section className="settings-section esp-settings">
      <h2>IQ receiver & recording</h2>
      <Choice label="IQ decimation" value={c.decimation ?? 128} options={[64,128,256,512,1024].map(d => [d, `÷${d} · ${(c.sampleRate / d / 1000).toFixed(3)} kS/s`])} change={decimation => patch({ decimation })} />
      <Choice label="IQ precision" value={c.bits ?? 8} options={[[4, '4 bits/component · packed'], [8, '8 bits/component'], [16, '16 bits/component']]} change={bits => patch({ bits, shift: Math.max(0, 15 - bits) })} />
      <Choice label="IQ frequency path" value={c.iqMode ?? 0} options={[[0, 'Zero IF'], [2, 'Shift +fs/4 before decimation']]} change={iqMode => patch({ iqMode })} />
      <Choice label="IQ output shift" value={c.shift ?? 7} options={Array.from({ length: 25 }, (_, i): [number, string] => [i, `${i} bits right shift`])} change={shift => patch({ shift })} />
      <p className="settings-note">Live IQ uses native C++ FFT/window/DC and the existing demodulators. USB budget: up to 250 kS/s at 4/8 bits, 125 kS/s at 16 bits. Decimation and FFT are constrained automatically. +fs/4 places the received centre fs/4 above the LO. Control changes and recordings interrupt acquisition; select continuous for normal reception.</p>
      <div className="settings-derived"><span>Display sample rate</span><strong>{(espDisplayRate(c) / 1000).toFixed(3)} kS/s</strong></div>
      <Choice label="IQ recording duration" value={recordMs} options={[100,250,500,1000,2000].map(v => [v, `${v} ms`])} change={setRecordMs} />
      <button type="button" disabled={unavailable} onClick={() => void run(`IQREC ${recordMs} ${c.decimation ?? 128} ${c.bits ?? 8} ${code} ${c.shift ?? 7} ${c.iqMode ?? 0}`)}>Record IQS frames</button>
    </section>
    <section className="settings-section esp-settings">
      <h2>Raw captures</h2>
      <label><span>Capture format</span><select value={format} onChange={e => setFormat(e.target.value)}><option value="CAP16">CAP16 · signed 8-bit I/−Q</option><option value="CAP20">CAP20 · packed 10-bit I/−Q</option><option value="CAP">CAP · raw 32-bit words</option></select></label>
      <label><span>Complex samples · 256–16380</span><input type="number" min={256} max={16380} value={samples} onChange={e => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 256 && n <= 16380) setSamples(n); }} /></label>
      <button type="button" disabled={unavailable} onClick={() => void run(`${format} ${samples} ${code}`)}>Capture burst</button>
      <Choice label="Repeated snapshots" value={repeats} options={[1,2,4,8,16,32,64].map(v => [v, `${v} bursts`])} change={setRepeats} />
      <button type="button" disabled={unavailable || format === 'CAP'} onClick={() => void run(`RXRUN ${samples} ${code} ${repeats} ${format === 'CAP16' ? 16 : 20}`)}>Capture RXRUN series</button>
      <Choice label="Ring banks" value={units} options={[[1,'1 bank'],[2,'2 banks'],[3,'3 banks']]} change={setUnits} />
      <button type="button" disabled={unavailable} onClick={() => void run(`RINGCAP ${units} ${code}`)}>Capture contiguous ring banks</button>
      <button type="button" disabled={unavailable} onClick={() => void run(`RING 500 ${code}`)}>Run ring diagnostics · 500 ms</button>
      <p className="settings-note">Captures pause the live display and finish at a protocol boundary. CRC is checked natively. Files retain the firmware packing and −Q convention; IQS files include per-frame headers and CRC. Metadata is provided separately.</p>
      {capture && <><div className="settings-derived"><span>Verified capture</span><strong>{captureBytes.toLocaleString('en-US')} bytes</strong></div>
        <button type="button" onClick={() => { const bytes = new Uint8Array(captureBytes); for (let i = 0; i < bytes.length; ++i) bytes[i] = parseInt(capture.payloadHex!.slice(i * 2, i * 2 + 2), 16); download('esp-sdr-capture.bin', bytes, 'application/octet-stream'); }}>Download capture binary</button>
        <button type="button" onClick={() => download('esp-sdr-capture.json', JSON.stringify({ control: c, command: capture.command, reply: capture.reply, bytes: captureBytes, crcValidated: true }, null, 2), 'application/json')}>Download capture metadata</button></>}
    </section>
    <section className="settings-section esp-settings">
      <h2>Telemetry & device</h2>
      <button type="button" disabled={unavailable} onClick={() => void run('REFRESH')}>Refresh device state</button>
      {hasStats && <dl className="timebase-readout">
        {['Core 0 load ‰','Core 1 load ‰','FFT coverage ‰','Core flags','Free heap · bytes','Largest heap block','Abandoned work','Dropped frames','Bank lateness · samples','Output queue ‰','FFTs/s'].map((name,i) => <div key={name}><dt>{name}</dt><dd>{stats[i]}</dd></div>)}
      </dl>}
      {telemetry.IQS && <pre className="esp-readout">{telemetry.IQS}</pre>}
      <details className="advanced-group"><summary>Firmware, transport & capabilities</summary><pre className="esp-readout">{Object.values(device).join('\n\n') || 'Connect to read device capabilities.'}</pre><p className="settings-note">COM6 is native USB. UART baud switching applies only to a UART session and is unavailable here. Flash installation and build-only register probes are outside the running receiver interface.</p></details>
      <label><span>Diagnostic query</span><select value={query} onChange={e => setQuery(e.target.value)}>{['INFO','CAPS','VERSION?','TRANSPORT?','LIMITS?','RANGE?','SPECINFO?','GAIN?','DUAL?','ASSIST?','DC?','LPF?','RINGINFO?','GPIO?'].map(v => <option key={v}>{v}</option>)}</select></label>
      <button type="button" disabled={unavailable} onClick={() => void run(query)}>Read diagnostic</button>
      <output className="esp-readout" role="status">{message}</output>
    </section>
    <section className="settings-section esp-settings"><details className="advanced-group"><summary>GPIO outputs</summary><p className="settings-note">Z = high impedance; 0/1 = driven output. Pin numbers are chip GPIO numbers. Only pins advertised by the device are shown. No GPIO is changed on connection.</p>
      <div className="esp-gpio">{Array.from(pins, match => <div key={match[1]}><span>GPIO {match[1]}</span>{['Z','0','1'].map(state => <button type="button" key={state} aria-label={`GPIO ${match[1]} ${state}`} aria-pressed={match[2] === state} disabled={unavailable} onClick={() => void run(`GPIO ${match[1]} ${state}`)}>{state}</button>)}</div>)}</div>
    </details></section>
  </>;
}
