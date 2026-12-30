const { BrowserWindow, dialog, ipcMain } = require('electron');
const { spawn, execFile } = require('node:child_process');
const { createWriteStream } = require('node:fs');
const { unlink, rename, writeFile } = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const { Transform } = require('node:stream');
const { createInterface } = require('node:readline');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const { espArguments } = require('./esp-arguments.cjs');

const exec = promisify(execFile);
const validPort = port => typeof port === 'string' && /^COM[1-9]\d{0,3}$/.test(port);
const options = { windowsHide: true, timeout: 7000, maxBuffer: 16384 };

function registerEspNative(helper, getWindow) {
  let live = null, exclusive = false, discovery = null, captureProcess = null, tx = null, monitor = null;
  const allowed = event => event.sender === getWindow()?.webContents &&
    event.senderFrame === event.sender.mainFrame && event.senderFrame?.url.startsWith('file:');
  const message = (sender, channel, data) => {
    if (!sender.isDestroyed()) sender.send(channel, data);
  };

  const stop = () => {
    if (!live || live.stopping) return;
    live.stopping = true;
    const child = live.child;
    child.stdin.end('q\n');
    const limit = setTimeout(() => child.kill(), 2000);
    child.once('close', () => clearTimeout(limit));
  };

  ipcMain.on('esp-native:message', (event, id, raw) => {
    if (!allowed(event) || !Number.isSafeInteger(id) || (raw !== null && (typeof raw !== 'string' || raw.length > 8192))) return;
    const send = data => message(event.sender, 'esp-native:event', { id, data });
    const fail = error => send(JSON.stringify({ type: 'error', message: error }));
    if (raw === null) { if (live?.id === id) stop(); return; }
    try {
      const config = JSON.parse(raw);
      if (config.type === 'connect') {
        if (live || exclusive || discovery) throw new Error('ESP-SDR is busy. Stop the current operation first.');
        const args = espArguments(config);
        const zephyr = args[0] === 'WINUSB';
        const child = spawn(helper, zephyr ? ['--zephyr-live', ...args.slice(1)] : args,
          { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        const session = { child, id, port: args[0], config, stopping: false, device: { port: args[0], active: true } };
        live = session;
        event.sender.once('destroyed', stop);
        child.stdin.on('error', error => { if (!session.stopping) fail(error.message); });
        child.on('error', error => fail(error.message));
        child.on('close', () => {
          event.sender.removeListener('destroyed', stop);
          if (live === session) live = null;
          send(null);
        });
        let diagnostic = '', buffer = Buffer.alloc(0);
        child.stderr.on('data', chunk => {
          diagnostic += chunk.toString();
          let end;
          while ((end = diagnostic.indexOf('\n')) >= 0) {
            const line = diagnostic.slice(0, end).trimEnd();
            diagnostic = diagnostic.slice(end + 1);
            if (line.startsWith('READY ')) send(JSON.stringify({ type: 'ready', hwVer: 0, message: line }));
            else if (line.startsWith('ERROR ')) fail(line.slice(6));
            else if (line.startsWith('EVENT ')) {
              try {
                const update = JSON.parse(line.slice(6));
                const field = { INFO: 'info', CAPS: 'caps', 'TRANSPORT?': 'transport', 'VERSION?': 'version' }[update.command];
                if (field && update.kind === 'device') session.device[field] = update.reply;
                send(JSON.stringify({ type: 'esp-event', event: update }));
              } catch { fail('Invalid native ESP-SDR event.'); }
            }
          }
        });
        child.stdout.on('data', chunk => {
          if (session.stopping) return;
          buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
          while (buffer.length >= 28) {
            const bytes = 28 + buffer.readUInt32LE(8);
            if (buffer.readUInt32LE(0) !== 0x46505352 || bytes > 256 * 1024) {
              fail('Invalid ESP-SDR frame.'); stop(); return;
            }
            if (buffer.length < bytes) break;
            send(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + bytes));
            buffer = buffer.subarray(bytes);
          }
        });
      } else if (live?.id === id && !live.stopping) {
        if (config.type === 'control' || config.type === 'dsp') {
          const next = { ...live.config, ...config };
          const args = espArguments(next);
          if (args[0] !== live.port) throw new Error('Stop before changing the USB port.');
          live.config = next;
          live.child.stdin.write(`E ${args.slice(1).join(' ')}\n`);
        } else if (config.type === 'esp-command' && Number.isSafeInteger(config.id) && config.id > 0 &&
          typeof config.command === 'string' && /^[A-Z0-9? +.-]{1,128}$/i.test(config.command)) {
          if (live.port === 'WINUSB' && config.command !== 'IQREC') send(JSON.stringify({ type: 'esp-event', event: {
            kind: 'result', command: config.command, reply: 'ERR command requires legacy ESP-SDR serial firmware', id: config.id
          } }));
          else live.child.stdin.write(`C ${config.id} ${config.command}\n`);
        }
      }
    } catch (error) { fail(error.message); }
  });

  ipcMain.handle('esp-native:discover', async event => {
    if (!allowed(event)) throw new Error('Invalid ESP discovery caller.');
    if (exclusive) throw new Error('High-speed capture running.');
    discovery ??= (async () => {
      const zephyr = live?.port === 'WINUSB' ? Promise.resolve(live.device)
        : exec(helper, ['--zephyr-probe'], options).then(({ stdout }) => {
          const info = JSON.parse(stdout);
          return { port: 'WINUSB', info: info.firmware, caps: 'ZEPHYR_WINUSB', transport: 'WinUSB', active: false,
            labTx: info.labTx === true, txGainMax: info.txGainMax };
        }, () => null);
      const { stdout } = await exec(helper, ['--list'], options);
      const ports = [...new Set(stdout.trim().split(/\s+/).filter(validPort))].slice(0, 8);
      const serial = await Promise.all(ports.map(async port => {
        if (live?.port === port) return live.device;
        try {
          const { stdout } = await exec(helper, ['--probe', port], options);
          return { port, ...JSON.parse(stdout), active: false };
        } catch (error) {
          return { port, error: String(error.stderr || error.message).split(/\r?\n/)[0] };
        }
      }));
      const native = await zephyr;
      return native ? [native, ...serial] : serial;
    })().finally(() => { discovery = null; });
    return discovery;
  });

  function stopTx() {
    if (tx && !tx.stdin.destroyed && !tx.stdin.writableEnded) tx.stdin.end('q');
  }
  ipcMain.handle('esp-native:tx-stop', event => {
    if (!allowed(event)) throw new Error('Invalid TX caller.');
    stopTx();
  });
  ipcMain.handle('esp-native:tx', async (event, cfg, data) => {
    if (!allowed(event)) throw new Error('Invalid TX caller.');
    if (live || exclusive || discovery) throw new Error('Stop RX and other USB operations before TX.');
    const { mode, frequencyHz, rate, duration, gain, stagedOnly, authorized } = cfg ?? {};
    const stream = mode === 0;
    const max = mode <= 1 ? 65520 : 16380;
    const count = data instanceof ArrayBuffer ? data.byteLength / 8 : 0;
    if (authorized !== true || typeof stagedOnly !== 'boolean' || !Number.isInteger(mode) ||
        mode < 0 || mode > 3 || !Number.isInteger(count) || count < 256 || count > max ||
        !Number.isInteger(frequencyHz) || frequencyHz < 100e6 || frequencyHz > 4000e6 || frequencyHz % 1e6 ||
        !(stream ? [15625, 31250, 62500, 125000, 250000] : [40000000, 80000000]).includes(rate) ||
        !Number.isInteger(duration) || duration < 1 || duration > 60000 ||
        !Number.isInteger(gain) || gain < 0 || gain > 17 || (stagedOnly && stream)) {
      throw new Error('Invalid or unauthorized TX Lab request.');
    }
    exclusive = true;
    try {
      const args = [stagedOnly ? '--zephyr-tx-stage' : '--zephyr-tx',
        mode, frequencyHz, rate, duration, gain, count].map(String);
      const child = tx = spawn(helper, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-8192); });
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8192); });
      child.stdin.on('error', () => { /* the process result reports setup errors */ });
      event.sender.once('destroyed', stopTx);
      const timer = setTimeout(() => { stopTx(); child.kill(); }, duration + 20000);
      try {
        const result = new Promise((resolve, reject) => {
          child.once('error', reject);
          child.once('close', code => {
            if (code !== 0) reject(new Error(stderr.trim() || 'Native TX helper exited; device watchdog is the fallback.'));
            else {
              try { resolve(stdout.trim() ? JSON.parse(stdout) : { active: false }); }
              catch (error) { reject(error); }
            }
          });
        });
        if (stagedOnly) child.stdin.end(Buffer.from(data));
        else child.stdin.write(Buffer.from(data));
        return await result;
      } finally {
        clearTimeout(timer);
        event.sender.removeListener('destroyed', stopTx);
      }
    } finally {
      tx = null;
      exclusive = false;
    }
  });

  ipcMain.handle('esp-native:hs-info', async (event, port) => {
    if (!allowed(event) || !validPort(port)) throw new Error('Invalid ESP-SDR port.');
    if (live || exclusive || discovery) throw new Error('Stop live RX before reading capture capabilities.');
    exclusive = true;
    try {
      const { stdout } = await exec(helper, ['--hs-info', port], options);
      const [tag, version, maxSamples, sramBytes, psramBytes, psramFree, maxPayloadBytes, maxBursts, bufferedBytes, internalFree, tx, stagedBytes, stagedRate] = stdout.trim().split(/\s+/);
      if (tag !== 'HSINFO' || !['0', '1'].includes(version)) throw new Error('High-speed capture firmware required.');
      return { extended: version === '1', maxSamples: +maxSamples, sramBytes: +sramBytes, psramBytes: +psramBytes, psramFree: +psramFree, maxPayloadBytes: +maxPayloadBytes, maxBursts: +maxBursts, bufferedBytes: +bufferedBytes, internalFree: +internalFree, tx: tx === '1', stagedBytes: +stagedBytes || 0, stagedRate: +stagedRate || 0 };
    } catch (error) {
      throw new Error(String(error.stderr || error.message).split(/\r?\n/)[0]);
    } finally { exclusive = false; }
  });

  ipcMain.handle('esp-native:stage', async (event, config) => {
    if (!allowed(event) || !validPort(config?.port)) throw new Error('Invalid ESP-SDR port.');
    if (live || exclusive || discovery) throw new Error('Stop live RX before staging a waveform.');
    const { port, rate, samples, tone, generate } = config;
    if (!Number.isInteger(rate) || rate < 1000 || rate > 80000000 ||
        (generate && (!Number.isInteger(samples) || samples < 64 || samples > 16380 ||
          !Number.isInteger(tone) || tone <= 0 || tone >= rate / 2))) throw new Error('Invalid waveform settings.');
    exclusive = true;
    try {
      let args;
      if (generate) {
        args = ['--hs-generate', port, samples, rate, tone];
      } else {
        const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
          title: 'Select your own or authorized waveform', properties: ['openFile'],
          filters: [{ name: 'Raw I/Q', extensions: ['iq32', 'cf32', 'cs16', 'bin'] }]
        });
        if (canceled || !filePaths[0]) return null;
        args = ['--hs-stage', port, rate, filePaths[0]];
      }
      const child = execFile(helper, args.map(String), { ...options, timeout: 90000 }, (error, stdout, stderr) => {
        if (error) finished.reject(new Error(stderr.split(/\r?\n/).find(line => line.startsWith('ERROR ')) || error.message));
        else finished.resolve(stdout);
      });
      captureProcess = child;
      const finished = {};
      const complete = new Promise((resolve, reject) => Object.assign(finished, { resolve, reject }));
      const stderrLines = createInterface({ input: child.stderr, crlfDelay: Infinity });
      stderrLines.on('line', line => {
        const fields = /^HSPROGRESS (\d+) (\d+)$/.exec(line);
        if (fields) message(event.sender, 'esp-native:hs-progress', { received: +fields[1], expected: +fields[2] });
      });
      const [tag, bytes, verifiedRate, crc, elapsedUs] = (await complete).trim().split(/\s+/);
      if (tag !== (generate ? 'HSGEN' : 'HSBUFCRC') || +verifiedRate !== rate || !/^[\da-f]{8}$/i.test(crc))
        throw new Error('Incomplete staging confirmation.');
      return { bytes: +bytes, rate, crc, generated: generate, usbBytesPerSecond: +elapsedUs > 0 ? +bytes * 1e6 / +elapsedUs : null };
    } finally {
      captureProcess = null;
      exclusive = false;
    }
  });

  ipcMain.handle('esp-native:hs-capture', async (event, config) => {
    if (!allowed(event) || !validPort(config?.port)) throw new Error('Invalid ESP-SDR port.');
    if (live || exclusive || discovery) throw new Error('Stop live RX before starting high-speed capture.');
    const { port, mhz, rate, samples, bursts } = config;
    if (![mhz, rate, samples, bursts].every(Number.isInteger) || mhz < 100 || mhz > 6000 ||
        ![16, 40, 80].includes(rate) || samples < 256 || samples > 16380 || bursts < 1 || bursts > 256 ||
        samples * bursts * 4 > 8 * 1024 ** 2) throw new Error('Invalid recording parameters.');
    let tempFile, tempMeta, child;
    exclusive = true;
    try {
      const save = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
        title: 'Save raw ESP I/Q capture', defaultPath: 'esp-capture.iq32',
        filters: [{ name: 'ESP raw IQ words', extensions: ['iq32'] }]
      });
      if (save.canceled || !save.filePath) return null;
      const target = save.filePath;
      tempFile = target + '.' + randomUUID() + '.part';
      tempMeta = tempFile + '.json';
      const rateCode = rate === 80 ? 0 : rate === 40 ? 1 : 6;
      child = spawn(helper, ['--hs-capture', port, mhz, rateCode, samples, bursts].map(String), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      captureProcess = child;
      child.stderr.setEncoding('utf8');
      let stderr = '', received = 0, lastProgress = 0;
      const expected = samples * bursts * 4, hash = createHash('sha256');
      const closed = new Promise(resolve => {
        child.once('error', error => { stderr += error.message; });
        child.once('close', code => resolve(code));
      });
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-131072); });
      const timeout = setTimeout(() => child.kill(), 90000);
      const meter = new Transform({ transform(chunk, _encoding, done) {
        received += chunk.length;
        if (received > expected) { done(new Error('Capture exceeds requested size.')); return; }
        hash.update(chunk);
        if (Date.now() - lastProgress >= 100 || received === expected) {
          lastProgress = Date.now();
          message(event.sender, 'esp-native:hs-progress', { received, expected });
        }
        done(null, chunk);
      } });
      try {
        await pipeline(child.stdout, meter, createWriteStream(tempFile, { flags: 'wx' }));
        if (await closed !== 0 || received !== expected) throw new Error(stderr.split(/\r?\n/).find(line => line.startsWith('ERROR ')) || 'Capture transfer incomplete.');
      } finally { clearTimeout(timeout); }
      const meta = stderr.split(/\r?\n/).find(line => line.startsWith('HSMETA '));
      if (!meta) throw new Error('Capture metadata is incomplete.');
      const metadata = JSON.parse(meta.slice(7));
      const reportLine = stderr.split(/\r?\n/).find(line => line.startsWith('EVENT ') && line.includes('"downloadUs"'));
      const usbUs = reportLine ? Number(JSON.parse(reportLine.slice(6)).reply) : 0;
      const result = { ...metadata, file: target, bytes: received, sha256: hash.digest('hex'),
        usbBytesPerSecond: usbUs > 0 ? received * 1e6 / usbUs : null, savedAt: new Date().toISOString() };
      await writeFile(tempMeta, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
      await rename(tempFile, target);
      await rename(tempMeta, target + '.json');
      return result;
    } finally {
      if (child?.exitCode === null) child.kill();
      captureProcess = null;
      if (tempFile) await unlink(tempFile).catch(() => {});
      if (tempMeta) await unlink(tempMeta).catch(() => {});
      exclusive = false;
    }
  });
  const stopMonitor = () => {
    if (monitor && !monitor.stdin.destroyed && !monitor.stdin.writableEnded) monitor.stdin.end('q');
  };
  ipcMain.handle('esp-native:monitor-start', (event, channels, interval) => {
    if (!allowed(event)) throw new Error('Invalid monitor caller.');
    if (live || exclusive || discovery) throw new Error('Stop ESP-SDR RX/TX before starting the monitor.');
    if (!Array.isArray(channels) || channels.length < 1 || channels.length > 79 ||
        new Set(channels).size !== channels.length || !channels.every(ch => Number.isInteger(ch) && ch >= 0 && ch < 79) ||
        !Number.isInteger(interval) || interval < 10 || interval > 2000) throw new Error('Invalid monitor settings.');
    const child = spawn(helper, ['--zephyr-monitor', channels.join(','), String(interval), '0'],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    monitor = child;
    exclusive = true;
    let rows = [], diagnostic = '';
    const emit = () => {
      if (rows.length) message(event.sender, 'esp-native:monitor-event', { rows });
      rows = [];
    };
    const timer = setInterval(emit, 120);
    const reader = createInterface({ input: child.stdout });
    reader.on('line', line => {
      try {
        const row = JSON.parse(line);
        if (row.channel >= 0 && row.channel < 79 && row.samples > 0) rows.push(row);
        if (rows.length >= 79) emit();
      } catch {
        diagnostic = 'Invalid native channel monitor frame.';
        stopMonitor();
      }
    });
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-2000); });
    child.stdin.on('error', () => {});
    child.once('error', error => { diagnostic = error.message; });
    event.sender.once('destroyed', stopMonitor);
    child.once('close', code => {
      clearInterval(timer);
      reader.close();
      emit();
      event.sender.removeListener('destroyed', stopMonitor);
      monitor = null;
      exclusive = false;
      message(event.sender, 'esp-native:monitor-event', { done: true, error: code === 0 ? undefined : diagnostic.trim() || 'The ESP-SDR monitor stopped.' });
    });
  });
  ipcMain.handle('esp-native:monitor-stop', event => {
    if (!allowed(event)) throw new Error('Invalid monitor caller.');
    stopMonitor();
  });
  return () => { stop(); stopTx(); stopMonitor(); captureProcess?.kill(); };
}
module.exports = { registerEspNative };
