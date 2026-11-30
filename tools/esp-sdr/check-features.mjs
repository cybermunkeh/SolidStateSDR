import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const child = spawn(fileURLToPath(new URL('./esp_sdr.exe', import.meta.url)), [process.argv[2] ?? 'COM6','2442','16000000','2048','-1','-100','-25'], { windowsHide: true });
let pending = Buffer.alloc(0), text = '', failure, serial = 0;
const events = [], shapes = [], requests = new Map(), logs = [];
const deadline = setTimeout(() => { failure = new Error('Feature test timed out'); child.kill(); }, 45000);
child.on('error', e => { failure = e; });
child.stderr.on('data', data => {
  text += data;
  for (;;) { const at = text.indexOf('\n'); if (at < 0) break; const line = text.slice(0, at).trim(); text = text.slice(at + 1);
    if (line.startsWith('EVENT ')) {
      const event = JSON.parse(line.slice(6)); events.push({ ...event, payloadHex: event.payloadHex ? `[${event.payloadHex.length/2} bytes]` : '' });
      if (event.id && requests.has(event.id)) { requests.get(event.id)(event); requests.delete(event.id); }
    } else logs.push(line);
  }
});
child.stdout.on('data', data => {
  pending = Buffer.concat([pending, data]);
  while (pending.length >= 28) {
    if (pending.readUInt32LE(0) !== 0x46505352) { failure = new Error('Invalid native frame'); child.kill(); return; }
    const bytes = 28 + pending.readUInt32LE(8);
    if (pending.length < bytes) break;
    const packet = pending.subarray(0, bytes); pending = pending.subarray(bytes);
    shapes.push({ type: packet.readUInt16LE(6), rate: packet.readUInt32LE(20), bins: packet.readUInt32LE(28), gaps: packet.readUInt16LE(6) === 1 ? packet.readUInt32LE(32) : 0 });
  }
});
const closed = new Promise(resolve => child.once('close', resolve));
const waitFor = async (check, name) => { for (let n=0; n<100; ++n) { if (failure) throw failure; if (check()) return; await delay(100); } throw new Error(`Missing ${name}: ${logs.join('\n')}`); };
const request = command => new Promise(resolve => { const id = ++serial; requests.set(id, resolve); child.stdin.write(`C ${id} ${command}\n`); });
try {
  await waitFor(() => shapes.length >= 10, 'initial spectra');
  child.stdin.write('E 2442 16000000 1024 30 -100 -25 20 125 1 0 0 2 4 1 250 17 0 128 8 7 0 hann am 6000 0 0\n');
  await waitFor(() => logs.some(s => s.includes('bw=20 offset=125 detector=1 dc=0 dual=0')), 'advanced control application');
  await request('REFRESH');
  assert.ok(events.some(e => e.command === 'DC?' && e.reply === 'DC 0'));
  assert.ok(events.some(e => e.command === 'DUAL?' && e.reply.startsWith('DUAL 0 ')));
  assert.ok(events.some(e => e.command === 'LPF?' && e.reply.startsWith('LPF 17 ')));
  const captures = [];
  for (const [command, bytes] of [['CAP16 4096 6',8192],['CAP20 4096 6',10240],['CAP 4096 6',16384],['RXRUN 4096 6 2 16',16384],['RINGCAP 3 6',null],['IQREC 250 128 8 6 7 0',null]]) {
    const result = await request(command);
    assert.ok(!result.reply.startsWith('ERR'), result.reply);
    assert.ok(result.payloadHex?.length > 0, command);
    if (bytes) assert.equal(result.payloadHex.length/2, bytes);
    captures.push({ command, bytes: result.payloadHex.length/2 });
  }
  const ring = await request('RING 250 6'); assert.ok(ring.reply.startsWith('RING 0 '), ring.reply);
  const invalid = await request('GPIO 99 1'); assert.ok(invalid.reply.startsWith('ERR'), 'Unavailable pins must be rejected');
  assert.ok(events.some(e => e.kind === 'telemetry' && e.command === 'SPS1' && e.reply.split(' ').length === 11));
  child.stdin.write('E 2442 16000000 2048 -1 -100 -25 0 0 0 1 1 1 1 1 0 -1 1 128 8 7 0 hann am 6000 0 0\n');
  await waitFor(() => shapes.some(s => s.type === 1 && s.rate === 125000 && s.bins === 2048) && shapes.some(s => s.type === 2), 'IQ FFT and audio frames');
  const beforePause = shapes.length;
  await request('RING 250 6');
  await waitFor(() => shapes.slice(beforePause).some(s => s.type === 1 && s.gaps > 0), 'IQ sample-time gaps after a diagnostic pause');
  child.stdin.write('E 2442 16000000 4096 -1 -100 -25 0 0 0 1 2 1 1 1 500 -1 1 256 16 0 2 blackman usb 2400 1500 0\n');
  await waitFor(() => shapes.some(s => s.type === 1 && s.rate === 62500 && s.bins === 4096), '16-bit IQ and alternate DSP window');
  child.stdin.end('q\n');
  const code = await closed;
  assert.equal(code, 0, logs.join('\n')); assert.equal(pending.length, 0);
  console.log(JSON.stringify({ ok: true, nativeFrames: shapes.length, captures, telemetry: true, iqFftAudio: true, invalidGpioRejected: true, logs }, null, 2));
} catch (e) { console.error(e); child.kill(); process.exitCode = 1; }
finally { clearTimeout(deadline); }
