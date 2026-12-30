import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import espConfig from '../desktop/esp-arguments.cjs';

const listenHost = process.env.RSP1_BRIDGE_HOST ?? '127.0.0.1';
const listenPort = Number.parseInt(process.env.RSP1_BRIDGE_PORT ?? '8765', 10);

const helper = process.env.RSP1_HELPER_PATH
  ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'rsp1-direct', 'rsp1_direct.exe');
const helperDirectory = path.dirname(helper);
const espHelper = process.env.ESP_SDR_HELPER_PATH ?? path.join(helperDirectory, '..', 'esp-sdr', 'esp_sdr.exe');
function rsp1RuntimeEnvironment() {
  if (process.platform !== 'win32') return process.env;
  const arch = process.arch === 'ia32' ? 'x86' : process.arch;
  const roots = [process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)']];
  const runtime = roots.filter(Boolean).map(root => path.join(root, 'SDRplay', 'API', arch))
    .find(dir => existsSync(path.join(dir, 'sdrplay_api.dll')));
  if (!runtime) return process.env;
  const pathKey = Object.keys(process.env).find(key => key.toUpperCase() === 'PATH') ?? 'Path';
  return { ...process.env, [pathKey]: [runtime, process.env[pathKey]].filter(Boolean).join(path.delimiter) };
}
const { espArguments } = espConfig;
function writeEspControl(native, config) {
  if (native?.stdin.writable) native.stdin.write(`E ${espArguments(config).slice(1).join(' ')}\n`);
}
const maxWebSocketBacklogBytes = 512 * 1024;
const nativeFrameMagic = 0x46505352;
const nativeFrameHeaderBytes = 28;
const maxNativeFrameBytes = 3 * 1024 * 1024;

const server = new WebSocketServer({ host: listenHost, port: listenPort });
let activeSession = null;
const runProbe = promisify(execFile);
let discoveryInProgress = null;

async function discoverEsp() {
  const options = { windowsHide: true, timeout: 4500, maxBuffer: 16384 };
  const { stdout } = await runProbe(espHelper, ['--list'], options);
  const ports = [...new Set(stdout.split(/\s+/).filter(port => /^COM[1-9]\d{0,3}$/.test(port)))].slice(0, 8);
  const devices = await Promise.all(ports.map(async port => {
    const active = activeSession?.esp;
    if (active?.port === port) return { ...active, active: true };
    try {
      const probe = await runProbe(espHelper, ['--probe', port], options);
      return { port, ...JSON.parse(probe.stdout), active: false };
    } catch (error) {
      return { port, error: String(error.stderr || error.message).split(/\r?\n/)[0].slice(0, 200) };
    }
  }));
  return devices;
}

export const bridgeReady = new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});

function stopNative(native) {
  if (!native || native.exitCode !== null) return;
  if (native.stdin.writable) native.stdin.end('q\n');
  const fallback = setTimeout(() => native.kill(), 2000);
  fallback.unref();
  native.once('close', () => clearTimeout(fallback));
}

function hardwareArguments(config) {
  const gainReductionDb = Math.min(59, Math.max(20, Math.round(config.gainReductionDb ?? config.gainDb ?? 59)));
  return [
    String(config.centerFrequencyHz),
    String(config.sampleRate),
    String(gainReductionDb),
    String(Math.max(0, Math.round(config.lnaState ?? 0))),
    String(config.agcMode ?? 'disabled'),
    String(config.ifType ?? 'zero'),
    String(config.loMode ?? 'auto'),
    String(config.hardwareDcOffset === false ? 0 : 1),
    String(config.hardwareIqCorrection === false ? 0 : 1),
    String(config.biasTEnable === true ? 1 : 0),
    String(config.rfNotchEnable === true ? 1 : 0),
    String(config.rfDabNotchEnable === true ? 1 : 0)
  ];
}

function nativeArguments(config) {
  const dsp = config.dsp ?? {};
  const demodulation = dsp.demodulation ?? {};
  return [
    ...hardwareArguments(config),
    String(dsp.fftSize ?? 16384),
    String(dsp.windowFunction ?? 'hann'),
    String(dsp.minDb ?? -80),
    String(dsp.maxDb ?? -10),
    String(Math.round(dsp.frequencyShiftHz ?? 0)),
    String(demodulation.dcRemove === false ? 0 : 1),
    String(demodulation.mode ?? 'wfm'),
    String(Math.round(demodulation.offsetHz ?? 0)),
    String(Math.max(1, Math.round(demodulation.bandwidthHz ?? 180000))), dsp.measure ? "1" : "0",
    config.emi ? "1" : "0", config.emi && config.snapshotIq ? "1" : "0"
  ];
}

function writeHardwareControl(native, config) {
  if (!native?.stdin.writable || !config) return;
  native.stdin.write(`H ${hardwareArguments(config).join(' ')}\n`);
}

function writeDspControl(native, dsp) {
  if (!native?.stdin.writable || !dsp) return;
  const demodulation = dsp.demodulation ?? {};
  native.stdin.write(
    `P ${Math.round(dsp.fftSize ?? 16384)} ${dsp.windowFunction ?? 'hann'} ${Number(dsp.minDb ?? -80)} ${Number(dsp.maxDb ?? -10)} ${Math.round(dsp.frequencyShiftHz ?? 0)} ${demodulation.dcRemove === false ? 0 : 1} ${demodulation.mode ?? 'wfm'} ${Math.round(demodulation.offsetHz ?? 0)} ${Math.max(1, Math.round(demodulation.bandwidthHz ?? 180000))} ${dsp.measure ? 1 : 0}\n`
  );
}

server.on('connection', (webSocket) => {
  let native = null;
  let sessionConfig = null;
  let launchNative = null;
  const fail = (message) => {
    if (webSocket.readyState === webSocket.OPEN) {
      webSocket.send(JSON.stringify({ type: 'error', message }));
    }
  };

  webSocket.on('message', (payload, isBinary) => {
    if (isBinary) {
      return;
    }

    let config;
    try {
      config = JSON.parse(payload.toString());
    } catch {
      fail('Invalid bridge configuration.');
      return;
    }
    if (config?.type === 'esp-discover') {
      discoveryInProgress ??= discoverEsp().finally(() => { discoveryInProgress = null; });
      const respond = result => {
        if (webSocket.readyState === webSocket.OPEN) webSocket.send(JSON.stringify({ type: 'esp-discovery', ...result }));
      };
      discoveryInProgress.then(devices => respond({ devices }), error => respond({ error: error.message }));
      return;
    }
    if (!config || typeof config !== 'object') return;
    if (sessionConfig?.emi && native) return;

    if (config.type === 'esp-command') {
      const id = Number(config.id), command = String(config.command ?? '');
      if (sessionConfig?.source === 'esp-sdr' && native?.stdin.writable && Number.isSafeInteger(id) && id > 0 && command.length <= 128 && /^[A-Za-z0-9? .+-]+$/.test(command))
        native.stdin.write(`C ${id} ${command}\n`);
      else webSocket.send(JSON.stringify({ type: 'esp-event', event: { kind: 'result', id, command, reply: 'ERR no active ESP-SDR session or invalid command' } }));
      return;
    }

    // Control-plane messages contain hardware state only. Keep accepting the
    // legacy update name while an older browser tab may still be connected.
    if ((config.type === 'control' || config.type === 'update') && native?.stdin.writable) {
      const gainReductionDb = config.gainReductionDb ?? config.gainDb;
      sessionConfig = { ...sessionConfig, ...config, gainReductionDb };
      if (sessionConfig.source === 'esp-sdr') { try { writeEspControl(native, sessionConfig); } catch (error) { fail(error.message); } }
      else writeHardwareControl(native, sessionConfig);
      return;
    }

    if (config.type === 'dsp' && native?.stdin.writable) {
      sessionConfig = { ...sessionConfig, dsp: config.dsp };
      if (sessionConfig.source === 'esp-sdr') { try { writeEspControl(native, sessionConfig); } catch (error) { fail(error.message); } }
      else writeDspControl(native, config.dsp);
      return;
    }

    if (config.type !== 'connect' || native) {
      return;
    }

    sessionConfig = config;
    const launch = () => {
      if (webSocket.readyState !== webSocket.OPEN) return;
      const launchConfig = sessionConfig;
      const gainReductionDb = launchConfig.gainReductionDb ?? launchConfig.gainDb;
      const selectedHelper = launchConfig.source === 'esp-sdr' ? espHelper : helper;
      let args;
      try { args = launchConfig.source === 'esp-sdr' ? espArguments(launchConfig) : nativeArguments({ ...launchConfig, gainReductionDb }); }
      catch (error) { fail(error.message); webSocket.close(); return; }
      native = spawn(selectedHelper, args, {
        cwd: path.dirname(selectedHelper),
        env: launchConfig.source === 'esp-sdr' ? process.env : rsp1RuntimeEnvironment(),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      // The helper may already have closed its pipe after a device error.
      native.stdin.on('error', error => {
        if (error.code !== 'EPIPE' || webSocket.readyState === 1)
          fail('Native control pipe: ' + error.message);
      });
      const session = { native, webSocket, emi: !!launchConfig.emi, esp: launchConfig.source === 'esp-sdr' ? { port: args[0] } : null };
      activeSession = session;
      let diagnostics = '';
      let nativeBuffer = Buffer.alloc(0);
      native.stderr.on('data', (chunk) => {
        diagnostics += chunk.toString();
        for (const line of diagnostics.split(/\r?\n/).slice(0, -1)) {
          if (line.startsWith('EVENT ') && webSocket.readyState === webSocket.OPEN) {
            try {
              const event = JSON.parse(line.slice(6));
              if (session.esp && event.kind === 'device') {
                const field = { INFO: 'info', CAPS: 'caps', 'TRANSPORT?': 'transport', 'VERSION?': 'version' }[event.command];
                if (field) session.esp[field] = event.reply;
              }
              webSocket.send(JSON.stringify({ type: 'esp-event', event }));
            }
            catch { fail('Invalid ESP-SDR event.'); }
          }
          if (line.startsWith('READY ') || line.startsWith('PERF ') || line.startsWith('STATUS ESP-SDR ')) console.error(`[sdr-native] ${line}`);
          if (line.startsWith('READY ') && webSocket.readyState === webSocket.OPEN) {
            const hwMatch = line.match(/\bhw=(\d+)/);
            webSocket.send(JSON.stringify({
              type: 'ready',
              message: line,
              hwVer: hwMatch ? Number(hwMatch[1]) : undefined
            }));
          }
          if (line.startsWith('STATUS ') && webSocket.readyState === webSocket.OPEN) {
            webSocket.send(JSON.stringify({ type: 'status', message: line.slice(7) }));
          }
          if (line.startsWith('ERROR ')) fail(line);
        }
        diagnostics = diagnostics.split(/\r?\n/).at(-1) ?? '';
      });
      native.stdout.on('data', (iq) => {
        nativeBuffer = nativeBuffer.length === 0 ? iq : Buffer.concat([nativeBuffer, iq]);
        while (nativeBuffer.length >= nativeFrameHeaderBytes) {
          if (nativeBuffer.readUInt32LE(0) !== nativeFrameMagic) {
            fail('Invalid native RSP1 DSP frame.');
            stopNative(native);
            return;
          }
          const payloadBytes = nativeBuffer.readUInt32LE(8);
          const frameBytes = nativeFrameHeaderBytes + payloadBytes;
          if (payloadBytes > maxNativeFrameBytes || frameBytes > maxNativeFrameBytes) {
            fail('Native RSP1 DSP frame exceeds the bridge limit.');
            stopNative(native);
            return;
          }
          if (nativeBuffer.length < frameBytes) return;
          const frame = nativeBuffer.subarray(0, frameBytes);
          nativeBuffer = nativeBuffer.subarray(frameBytes);
          if (webSocket.readyState === webSocket.OPEN && webSocket.bufferedAmount < maxWebSocketBacklogBytes) {
            webSocket.send(frame, { binary: true });
          }
        }
      });
      native.on('error', (error) => fail(`Cannot start native RSP1 helper: ${error.message}`));
      native.on('close', (code) => {
        if (activeSession === session) activeSession = null;
        if (code && diagnostics) fail(diagnostics);
        if (webSocket.readyState === webSocket.OPEN) webSocket.close();
      });
    };
    launchNative = launch;

    if (activeSession) {
      if (config.emi || activeSession.emi) { fail('Receiver busy. Stop the active session first.'); webSocket.close(); return; }
      const previous = activeSession;
      activeSession = null;
      previous.native.once('close', () => setTimeout(launch, 250));
      previous.webSocket.close();
      stopNative(previous.native);
    } else {
      launch();
    }
  });

  webSocket.on('close', () => stopNative(native));
  webSocket.on('error', () => stopNative(native));
});

server.on('listening', () => {
  console.log(`RSP1 bridge listening on ws://${listenHost}:${listenPort}`);
});

export async function shutdownBridge() {
  const session = activeSession;
  activeSession = null;
  let nativeClosed = Promise.resolve();
  if (session?.native && session.native.exitCode === null) {
    nativeClosed = new Promise((resolve) => session.native.once('close', resolve));
    stopNative(session.native);
  }
  session?.webSocket?.terminate();

  await Promise.race([
    nativeClosed,
    new Promise((resolve) => setTimeout(resolve, 2500))
  ]);
  await new Promise((resolve) => server.close(resolve));
}
