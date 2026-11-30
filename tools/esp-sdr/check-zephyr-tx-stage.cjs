const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const helper = join(__dirname, 'esp_sdr.exe');

function invoke(args, input) {
  const result = spawnSync(helper, args.map(String), { input, encoding: 'utf8', timeout: 20000, windowsHide: true });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return JSON.parse(result.stdout);
}

const before = invoke(['--zephyr-probe']);
assert.equal(before.labTx, true);
assert.equal(before.requestedMode, 0);
assert.equal(before.txActive, false);
for (const [mode, count] of [[1, 65520], [2, 16380], [3, 16380]]) {
  for (const rate of [40000000, 80000000]) {
    const iq = Buffer.alloc(count * 8);
    for (let i = 0; i < count; i++) {
      iq.writeFloatLE((i % 113 - 56) / 64, i * 8);
      iq.writeFloatLE((i % 97 - 48) / 64, i * 8 + 4);
    }
    const result = invoke(['--zephyr-tx-stage', mode, 2442000000, rate, 1000, 0, count], iq);
    assert.equal(result.stagedBytes, count * 4);
    assert.equal(result.active, false);
    const probe = invoke(['--zephyr-probe']);
    assert.equal(probe.requestedMode, 0);
    assert.equal(probe.txActive, false);
    console.log({ mode, rate, ...result });
  }
}
