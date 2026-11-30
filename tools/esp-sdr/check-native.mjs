import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

// Real hardware contract test: acquisition, frame integrity, live controls,
// clean shutdown. Fails if COM6 is absent, busy, or returns no spectra.
const helper = fileURLToPath(new URL('./esp_sdr.exe', import.meta.url));
const child = spawn(helper, [process.argv[2] ?? 'COM6', '2442', '16000000', '2048', '-1', '-100', '-25'], { windowsHide: true });
let pending = Buffer.alloc(0), diagnostics = '', frames = 0, lastTime = -1, sawUpdated = false;
const profiles = [16000000, 40000000, 80000000].flatMap(rate => [256, 512, 1024, 2048].map(bins => ({ rate, bins })));
let profile = -1, profileFrames = 0;
const verified = [];
let minimum = 255, maximum = 0, failure;
const deadline = setTimeout(() => { failure = new Error('ESP-SDR hardware test timed out'); child.kill(); }, 30000);
child.stderr.on('data', (chunk) => { diagnostics += chunk; });
child.stdout.on('data', (chunk) => {
  try {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 28) {
      assert.equal(pending.readUInt32LE(0), 0x46505352);
      assert.equal(pending.readUInt16LE(6), 1);
      const bytes = pending.readUInt32LE(8) + 28;
      assert.ok(bytes <= 262144);
      if (pending.length < bytes) break;
      const packet = pending.subarray(0, bytes); pending = pending.subarray(bytes);
      const bins = packet.readUInt32LE(28);
      assert.equal(bytes, 44 + bins * 2);
      const rate = packet.readUInt32LE(20);
      const sample = Number(packet.readBigUInt64LE(12));
      assert.ok(sample / rate > lastTime, 'Native time must advance, including across runs and rate changes');
      lastTime = sample / rate;
      for (const value of packet.subarray(44, 44 + bins)) { minimum = Math.min(minimum, value); maximum = Math.max(maximum, value); }
      ++frames;
      if (profile >= 0 && profile < profiles.length && bins === profiles[profile].bins && rate === profiles[profile].rate) {
        ++profileFrames;
        if (profileFrames === 15) {
          verified.push(profiles[profile]);
          if (profile === profiles.length - 1) { profile = profiles.length; child.stdin.end('q\n'); }
          else { ++profile; profileFrames = 0; const next = profiles[profile]; child.stdin.write(`E 2447 ${next.rate} ${next.bins} 30 -100 -25\n`); }
        }
      }
      if (frames === 20) { profile = 0; child.stdin.write(`E 2447 ${profiles[0].rate} ${profiles[0].bins} 30 -100 -25\n`); }
      if (bins === 1024 && rate === 40000000) sawUpdated = true;
    }
  } catch (error) { failure = error; child.kill(); }
});
child.on('error', (error) => { failure = error; });
child.on('close', (code) => {
  clearTimeout(deadline);
  try {
    if (failure) throw failure;
    assert.equal(code, 0, diagnostics);
    assert.ok(frames >= 90, `Only ${frames} frames received`);
    assert.ok(sawUpdated, 'Live rate/FFT update missing');
    assert.equal(verified.length, 12, 'All exposed rate/FFT combinations must work');
    assert.ok(maximum > minimum + 5, 'Spectrum data is flat');
    assert.equal(pending.length, 0, 'Truncated final frame');
    console.log(JSON.stringify({ ok: true, frames, minimum, maximum, profiles: verified, liveControl: sawUpdated, diagnostics }, null, 2));
  } catch (error) { console.error(error, diagnostics); process.exitCode = 1; }
});
