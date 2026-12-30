import { EspSdrControl, EspSdrEvent, Rsp1ConnectionConfig, Rsp1DspControl, Rsp1HardwareControl } from '../types';
import { openZephyr } from './ZephyrWebUsb';
import { Rsp1ControlPlane } from './Rsp1ControlPlane';
import { Rsp1IqDataPlane } from './Rsp1IqDataPlane';
import { parseRsp1IqFrame } from './Rsp1IqProtocol';
import { EspDesktopTransport, type ReceiverTransport } from './EspDesktop';
import {
  parseRsp1NativeFrame,
  Rsp1NativeAudioIqFrame,
  Rsp1NativeSpectrumFrame
} from './Rsp1NativeProtocol';

const MAX_NATIVE_SPECTRUM_FRAMES = 3;

interface QueuedNativeAudio {
  frame: Rsp1NativeAudioIqFrame;
  offset: number;
}

export class Rsp1Source {
  private stopUsb?: () => Promise<void>;
  private socket: ReceiverTransport | WebSocket | null = null;
  private readonly dataPlane = new Rsp1IqDataPlane();
  private readonly controlPlane = new Rsp1ControlPlane((control) => this.sendHardwareControl(control));
  private connected = false;
  private sampleRate = 0;
  private intentionalDisconnect = false;
  private nativeDspActive = false;
  private nativeSpectrumFrames: Rsp1NativeSpectrumFrame[] = [];
  private nativeAudioFrames: QueuedNativeAudio[] = [];
  private nativeAudioSamples = 0;
  private nativeAudioRate = 0;
  private nativeAudioOutput = new Float32Array(0);
  private pendingNativeRows = 0;
  private hardwareVersion = 0;
  currentGainDb?: number;
  onEspEvent: ((event: EspSdrEvent) => void) | null = null;
  private commandId = 0;
  private readonly espCommands = new Map<number, { resolve: (event: EspSdrEvent) => void; reject: (error: Error) => void; timer: number }>();

  requestEspCommand(command: string): Promise<EspSdrEvent> {
    if (!this.connected || this.socket?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Connect ESP-SDR first.'));
    if (this.espCommands.size >= 4) return Promise.reject(new Error('ESP-SDR command queue is busy.'));
    const id = ++this.commandId;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => { this.espCommands.delete(id); reject(new Error('ESP-SDR command timed out; reconnect before retrying a recording.')); }, 15000);
      this.espCommands.set(id, { resolve, reject, timer });
      this.socket!.send(JSON.stringify({ type: 'esp-command', id, command }));
    });
  }

  constructor(private readonly onConnectionLost?: () => void) {}

  async connect(connection: Rsp1ConnectionConfig, hardware: Rsp1HardwareControl, dsp: Rsp1DspControl): Promise<void> {
    await this.disconnect();
    this.currentGainDb = undefined;
    this.intentionalDisconnect = false;

    const desktop = window.fosphorNative;
    if (connection.source === 'esp-sdr' && !desktop) {
      if (!connection.esp) throw Error('Missing Zephyr controls');
      this.stopUsb = await openZephyr(connection.esp, this.dataPlane, () => {
        this.connected = false;
        this.onConnectionLost?.();
      });
      this.connected = true;
      this.sampleRate = hardware.sampleRate;
      return;
    }
    if (connection.source !== 'esp-sdr') await desktop?.ensureRsp1();
    const socket = connection.source === 'esp-sdr' && desktop
      ? new EspDesktopTransport(desktop)
      : new WebSocket(connection.bridgeUrl);
    if (socket instanceof WebSocket) socket.binaryType = 'arraybuffer';
    this.socket = socket;

    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Receiver connection timed out.')), 8000);
      socket.onclose = () => {
        window.clearTimeout(timeout);
        reject(new Error('Receiver closed before startup completed.'));
      };

      socket.onopen = () => {
        this.sampleRate = hardware.sampleRate;
        socket.send(JSON.stringify({ type: 'connect', ...hardware, ...connection, dsp }));
      };

      socket.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error(`Cannot connect to RSP1 bridge at ${connection.bridgeUrl}.`));
      };

      socket.onmessage = (event: { data: string | ArrayBuffer }) => {
        if (typeof event.data === 'string') {
          const message = JSON.parse(event.data) as { type?: string; message?: string; hwVer?: number; event?: EspSdrEvent };
          if (message.type === 'esp-event' && message.event) {
            const data = message.event;
            if (data.kind === 'result' && data.id) {
              const pending = this.espCommands.get(data.id);
              if (pending) { window.clearTimeout(pending.timer); this.espCommands.delete(data.id);
                if (data.reply.startsWith('ERR')) pending.reject(new Error(data.reply)); else pending.resolve(data);
              }
            }
            this.onEspEvent?.(data);
            return;
          }
          if (message.type === 'status' && message.message?.startsWith('gain ')) {
            const gain = Number(message.message.match(/\bcurrGain=([+-]?[\d.]+)/)?.[1]);
            this.currentGainDb = Number.isFinite(gain) ? gain : undefined;
          }
          if (message.type === 'ready') {
            window.clearTimeout(timeout);
            this.hardwareVersion = Number.isFinite(message.hwVer) ? Number(message.hwVer) : this.hardwareVersion;
            this.connected = true;
            resolve();
          } else if (message.type === 'error') {
            window.clearTimeout(timeout);
            if (this.connected) this.onConnectionLost?.();
            else reject(new Error(message.message ?? 'Receiver error.'));
          }
          return;
        }

        const buffer = event.data as ArrayBuffer;
        const nativeFrame = parseRsp1NativeFrame(buffer);
        if (nativeFrame) {
          this.nativeDspActive = true;
          if (nativeFrame.type === 'spectrum') this.enqueueNativeSpectrum(nativeFrame);
          else this.enqueueNativeAudio(nativeFrame);
          return;
        }
        const frame = parseRsp1IqFrame(buffer);
        if (frame) this.dataPlane.ingestUnsigned8(frame.iq, frame.firstSample);
        else this.dataPlane.ingestUnsigned8(new Uint8Array(buffer));
      };
    });

    socket.onclose = () => {
      this.cancelEspCommands();
      const wasConnected = this.connected;
      this.connected = false;
      if (wasConnected && !this.intentionalDisconnect) this.onConnectionLost?.();
    };
  }

  getLatestFrame(complexCount: number): Float32Array | null {
    return this.connected ? this.dataPlane.latestFrame(complexCount) : null;
  }

  getFrameEndingAt(complexCount: number, endSample: number): Float32Array | null {
    return this.connected ? this.dataPlane.frameEndingAt(complexCount, endSample) : null;
  }

  getSampleWindow(): { oldestSample: number; newestSample: number } | null {
    return this.connected ? this.dataPlane.getSampleWindow() : null;
  }

  /** Returns display-ready frames. The oldest frames are deliberately dropped
   * when rendering falls behind so a stalled UI never adds receiver latency. */
  takeNativeSpectrumFrames(): Rsp1NativeSpectrumFrame[] {
    if (!this.connected || !this.nativeDspActive || this.nativeSpectrumFrames.length === 0) return [];
    // Never turn a short browser/render stall into a multi-row texture upload
    // burst. The native side already timestamps rows at the display cadence;
    // releasing one row per animation frame keeps the waterfall motion steady
    // while the bounded queue still protects acquisition from the UI.
    const frames = [this.nativeSpectrumFrames.shift()!];
    if (this.pendingNativeRows > 0) {
      const first = frames[0];
      frames[0] = { ...first, gapRowsBefore: first.gapRowsBefore + this.pendingNativeRows };
      this.pendingNativeRows = 0;
    }
    return frames;
  }

  hasNativeDsp(): boolean {
    return this.connected && this.nativeDspActive;
  }

  getNativeAudioSampleRate(): number {
    return this.connected && this.nativeDspActive ? this.nativeAudioRate : 0;
  }

  getHardwareVersion(): number {
    return this.hardwareVersion;
  }

  readNativeAudioIq(complexCount: number): Float32Array | null {
    if (!this.connected || !this.nativeDspActive || complexCount <= 0 || this.nativeAudioSamples < complexCount) return null;
    const required = complexCount * 2;
    if (this.nativeAudioOutput.length !== required) this.nativeAudioOutput = new Float32Array(required);

    let destination = 0;
    let remaining = complexCount;
    while (remaining > 0) {
      const queued = this.nativeAudioFrames[0];
      if (!queued) return null;
      const available = queued.frame.iq.length / 2 - queued.offset;
      const take = Math.min(remaining, available);
      const sourceStart = queued.offset * 2;
      const sourceEnd = sourceStart + take * 2;
      for (let source = sourceStart; source < sourceEnd; source += 1) {
        this.nativeAudioOutput[destination] = queued.frame.iq[source] / 32768;
        destination += 1;
      }
      queued.offset += take;
      remaining -= take;
      this.nativeAudioSamples -= take;
      if (queued.offset === queued.frame.iq.length / 2) this.nativeAudioFrames.shift();
    }
    return this.nativeAudioOutput;
  }

  updateHardwareControl(control: Rsp1HardwareControl): void {
    if (control.sampleRate !== this.sampleRate) {
      this.sampleRate = control.sampleRate;
      this.dataPlane.reset();
      this.resetNativeFrames();
    }
    this.controlPlane.update(control);
  }

  updateDspControl(control: Rsp1DspControl): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'dsp', dsp: control }));
  }

  updateEspControl(esp: EspSdrControl, dsp?: Rsp1DspControl): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.resetNativeFrames();
      this.socket.send(JSON.stringify({ type: 'control', source: 'esp-sdr', esp, ...(dsp ? { dsp } : {}) }));
    }
  }

  private sendHardwareControl(control: Rsp1HardwareControl): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: 'control', ...control }));
  }

  async disconnect(): Promise<void> {
    this.cancelEspCommands();
    this.intentionalDisconnect = true;
    const close = this.stopUsb;
    this.stopUsb = undefined;
    if (close) await close().catch(() => {});
    this.connected = false;
    this.hardwareVersion = 0;
    this.sampleRate = 0;
    this.dataPlane.reset();
    this.resetNativeFrames();
    this.controlPlane.reset();
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
  }

  private cancelEspCommands(): void {
    for (const pending of this.espCommands.values()) { window.clearTimeout(pending.timer); pending.reject(new Error('ESP-SDR connection closed.')); }
    this.espCommands.clear();
  }

  private enqueueNativeSpectrum(frame: Rsp1NativeSpectrumFrame): void {
    while (this.nativeSpectrumFrames.length >= MAX_NATIVE_SPECTRUM_FRAMES) {
      const dropped = this.nativeSpectrumFrames.shift();
      this.pendingNativeRows += (dropped?.gapRowsBefore ?? 0) + 1;
    }
    this.nativeSpectrumFrames.push(frame);
  }

  private enqueueNativeAudio(frame: Rsp1NativeAudioIqFrame): void {
    if (this.nativeAudioRate !== 0 && this.nativeAudioRate !== frame.sampleRate) this.resetNativeAudio();
    this.nativeAudioRate = frame.sampleRate;
    this.nativeAudioFrames.push({ frame, offset: 0 });
    this.nativeAudioSamples += frame.iq.length / 2;
    const maximumBufferedSamples = Math.max(frame.sampleRate / 4, frame.sampleRate / 50);
    while (this.nativeAudioSamples > maximumBufferedSamples && this.nativeAudioFrames.length > 1) {
      const dropped = this.nativeAudioFrames.shift();
      if (dropped) this.nativeAudioSamples -= dropped.frame.iq.length / 2 - dropped.offset;
    }
  }

  private resetNativeFrames(): void {
    this.nativeDspActive = false;
    this.nativeSpectrumFrames = [];
    this.pendingNativeRows = 0;
    this.resetNativeAudio();
  }

  private resetNativeAudio(): void {
    this.nativeAudioFrames = [];
    this.nativeAudioSamples = 0;
    this.nativeAudioRate = 0;
  }
}
