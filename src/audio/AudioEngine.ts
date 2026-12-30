import { Rsp1Source } from '../sdr/Rsp1Source';
import { Rsp1NativeSpectrumFrame } from '../sdr/Rsp1NativeProtocol';
import { applyRsp1LoOffset, deriveRsp1LoOffsetHz } from '../sdr/Rsp1Tuning';
import {
  AudioSourceKind,
  DemodulationMode,
  Rsp1DemodulationControl,
  Rsp1DspControl,
  Rsp1HardwareControl,
  Rsp1StartConfig
} from '../types';
import { createTestSignal } from './TestSignalFactory';
import { deriveRsp1DemodulationCount } from './Rsp1Demodulation';

interface SourceHandle {
  output: AudioNode;
  stop: () => void;
}

import type { Channel } from './Measurement';

const ANALYZER_CAPTURE_SIZE = 32768;
const RSP1_AUDIO_INPUT_LIMIT = 1 << 18;

export class AudioEngine {
  private context: AudioContext | null = null;
  private inputGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;

  private sourceHandle: SourceHandle | null = null;
  private microphoneStream: MediaStream | null = null;

  private analysisBuffer = new Float32Array(ANALYZER_CAPTURE_SIZE);
  private frameCache = new Map<number, Float32Array>();

  private running = false;
  private currentSource: AudioSourceKind = 'microphone';
  private rsp1Source: Rsp1Source | null = null;
  private rsp1SampleRate = 0;
  private rsp1LoOffsetHz = 0;
  private rsp1AudioNode: ScriptProcessorNode | null = null;
  private rsp1AudioGain: GainNode | null = null;
  private rsp1AudioVolume = 0.8;
  private rsp1SquelchDb = -120;
  private rsp1SquelchGain = 1;
  private readonly rsp1DemodBuffer = new Float32Array(RSP1_AUDIO_INPUT_LIMIT);
  private rsp1AudioEndSample: number | null = null;
  private rsp1AudioSampleRemainder = 0;
  private rsp1Demodulation: DemodulationMode = 'wfm';
  private rsp1DemodulationBandwidthHz = 180_000;
  private rsp1DemodulationOffsetHz = 0;
  private rsp1DcRemove = true;
  private rsp1UsingNativeAudio = false;
  private dcPreviousI = 0;
  private dcPreviousQ = 0;
  private dcFilteredI = 0;
  private dcFilteredQ = 0;
  private fmPreviousI = 0;
  private fmPreviousQ = 0;
  private ssbPhase = 0;
  private rsp1DisconnectHandler: ((message: string) => void) | null = null;

  async initialize(): Promise<void> {
    if (this.context) {
      return;
    }

    const context = new AudioContext({ latencyHint: 'interactive' });
    const inputGain = context.createGain();
    const analyser = context.createAnalyser();
    const silentSink = context.createGain();

    analyser.fftSize = ANALYZER_CAPTURE_SIZE;
    analyser.smoothingTimeConstant = 0;
    analyser.minDecibels = -160;
    analyser.maxDecibels = 0;

    silentSink.gain.value = 0;

    inputGain.connect(analyser);
    analyser.connect(silentSink);
    silentSink.connect(context.destination);

    this.context = context;
    this.inputGain = inputGain;
    this.analyser = analyser;
    this.analysisBuffer = new Float32Array(analyser.fftSize);
  }

  async start(source: AudioSourceKind, file: File | null, rsp1Start?: Rsp1StartConfig, deviceId = '', channel:Channel = 'mix'): Promise<void> {
    if (source === 'esp-sdr') throw new Error('ESP-SDR uses its native serial spectrum source.');
    if (source === 'rsp1') {
      if (!rsp1Start) {
        throw new Error('RSP1 configuration is missing.');
      }
      await this.initialize();
      if (this.context && this.context.state !== 'running') await this.context.resume();
      await this.clearSource();
      const rsp1 = new Rsp1Source(() => {
        this.running = false;
        this.rsp1DisconnectHandler?.('RSP1 bridge connection was taken over or closed.');
      });
      this.rsp1Demodulation = rsp1Start.demodulation.mode;
      this.rsp1DemodulationBandwidthHz = rsp1Start.demodulation.bandwidthHz;
      this.rsp1DemodulationOffsetHz = rsp1Start.demodulation.offsetHz;
      this.rsp1DcRemove = rsp1Start.demodulation.dcRemove;
      this.rsp1LoOffsetHz = deriveRsp1LoOffsetHz(rsp1Start.hardware);
      await rsp1.connect(rsp1Start.connection, applyRsp1LoOffset(rsp1Start.hardware, this.rsp1LoOffsetHz), rsp1Start.dsp);
      this.rsp1Source = rsp1;
      this.rsp1SampleRate = rsp1Start.hardware.sampleRate;
      this.startRsp1Audio();
      this.currentSource = source;
      this.running = true;
      return;
    }

    await this.initialize();
    if (!this.context) {
      throw new Error('AudioContext initialization failed.');
    }

    if (this.context.state !== 'running') {
      await this.context.resume();
    }

    await this.setSource(source, file, deviceId, channel);
    this.running = true;
  }

  async setSource(source: AudioSourceKind, file: File | null, deviceId = '', channel:Channel = 'mix'): Promise<void> {
    if (!this.context || !this.inputGain) {
      throw new Error('Audio engine is not initialized.');
    }

    await this.clearSource();

    const context = this.context;

    const connectInput = (node: AudioNode, channels?:number) => {
      if(channel==='mix') {node.connect(this.inputGain!);return;}
      if(channel==='right' && channels !== 2 && (channels??0)<2)
        throw Error('Right channel requires a verified stereo source. Select Mono mix or Left.');
      const split=context.createChannelSplitter(2);
      node.connect(split);
      split.connect(this.inputGain!,channel==='left'?0:1);
    };
    if (source === 'microphone') {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Audio input requires HTTPS or localhost.');
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          channelCount: channel==='right' ? {min:2,ideal:2} : {ideal:2},
          echoCancellation: false,
          autoGainControl: false,
          noiseSuppression: false
        }
      });

      this.microphoneStream = stream;
      const track = stream.getAudioTracks()[0];
      track.onended = () => {
        if (this.microphoneStream !== stream) return;
        void this.stop();
        this.rsp1DisconnectHandler?.('Audio input disconnected.');
      };
      const mediaSource = context.createMediaStreamSource(stream);
      connectInput(mediaSource,track.getSettings().channelCount);

      this.microphoneStream = stream;
      this.sourceHandle = {
        output: mediaSource,
        stop: () => {
          track.onended = null;
          mediaSource.disconnect();
          stream.getTracks().forEach((track) => track.stop());
        }
      };

      this.currentSource = source;
      return;
    }

    if (source === 'file') {
      if (!file) {
        throw new Error('No local audio file selected.');
      }

      const arrayBuffer = await file.arrayBuffer();
      const decoded = await context.decodeAudioData(arrayBuffer);

      const fileSource = context.createBufferSource();
      fileSource.buffer = decoded;
      fileSource.loop = true;
      connectInput(fileSource,decoded.numberOfChannels);
      fileSource.start();

      this.sourceHandle = {
        output: fileSource,
        stop: () => {
          fileSource.stop();
          fileSource.disconnect();
        }
      };

      this.currentSource = source;
      return;
    }

    if (source === 'esp-sdr') throw new Error('ESP-SDR uses its native serial spectrum source.');
    if (source === 'rsp1') {
      throw new Error('RSP1 must be started with its bridge configuration.');
    }

    const generator = createTestSignal(context, source);
    generator.output.connect(this.inputGain);

    this.sourceHandle = {
      output: generator.output,
      stop: () => generator.stop()
    };

    this.currentSource = source;
  }

  inputSettings() {
    return this.microphoneStream?.getAudioTracks()[0]?.getSettings();
  }

  setInputGain(linearGain: number): void {
    if (!this.context || !this.inputGain) {
      return;
    }

    const gain = Number.isFinite(linearGain) ? Math.min(16, Math.max(0, linearGain)) : 1;
    this.inputGain.gain.setTargetAtTime(gain, this.context.currentTime, 0.015);
  }

  setRsp1DisconnectHandler(handler: ((message: string) => void) | null): void {
    this.rsp1DisconnectHandler = handler;
  }

  async attachEspAudio(source: Rsp1Source, sampleRate: number, control: Rsp1DemodulationControl): Promise<void> {
    await this.initialize();
    if (this.context?.state !== 'running') await this.context?.resume();
    // The ESP native helper supplies the same channelized AudioIq frames.
    this.rsp1Source = source;
    this.rsp1SampleRate = sampleRate;
    this.rsp1LoOffsetHz = 0;
    this.updateRsp1Demodulation(control);
    this.currentSource = 'esp-sdr';
    this.running = true;
    this.startRsp1Audio();
  }

  updateRsp1HardwareControl(control: Rsp1HardwareControl): void {
    if (!this.running || this.currentSource !== 'rsp1') return;
    if (this.rsp1SampleRate !== control.sampleRate) {
      this.rsp1AudioEndSample = null;
      this.rsp1AudioSampleRemainder = 0;
    }
    this.rsp1SampleRate = control.sampleRate;
    this.rsp1LoOffsetHz = deriveRsp1LoOffsetHz(control);
    this.rsp1Source?.updateHardwareControl(applyRsp1LoOffset(control, this.rsp1LoOffsetHz));
  }

  updateRsp1Demodulation(control: Rsp1DemodulationControl): void {
    this.rsp1Demodulation = control.mode;
    this.rsp1DemodulationBandwidthHz = control.bandwidthHz;
    this.rsp1DemodulationOffsetHz = Number.isFinite(control.offsetHz) ? control.offsetHz : 0;
    this.rsp1DcRemove = control.dcRemove;
    this.fmPreviousI = 0;
    this.fmPreviousQ = 0;
    this.rsp1AudioEndSample = null;
    this.rsp1AudioSampleRemainder = 0;
    this.rsp1UsingNativeAudio = false;
    this.dcPreviousI = 0;
    this.dcPreviousQ = 0;
    this.dcFilteredI = 0;
    this.dcFilteredQ = 0;
  }

  updateRsp1DspControl(control: Rsp1DspControl): void {
    if (!this.running || this.currentSource !== 'rsp1') return;
    this.rsp1Demodulation = control.demodulation.mode;
    this.rsp1DemodulationBandwidthHz = control.demodulation.bandwidthHz;
    this.rsp1DemodulationOffsetHz = control.demodulation.offsetHz;
    this.rsp1DcRemove = control.demodulation.dcRemove;
    this.rsp1Source?.updateDspControl(control);
  }

  setRsp1AudioVolume(volume: number): void {
    this.rsp1AudioVolume = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 0.8));
    if (this.context && this.rsp1AudioGain) {
      this.rsp1AudioGain.gain.setTargetAtTime(this.rsp1AudioVolume, this.context.currentTime, 0.015);
    }
  }

  setRsp1SquelchDb(thresholdDb: number): void {
    this.rsp1SquelchDb = Math.min(-20, Math.max(-120, Number.isFinite(thresholdDb) ? thresholdDb : -120));
  }

  private startRsp1Audio(): void {
    if (!this.context || this.rsp1AudioNode) return;
    const node = this.context.createScriptProcessor(1024, 0, 1);
    const gain = this.context.createGain();
    gain.gain.value = this.rsp1AudioVolume;
    node.onaudioprocess = (event) => {
      const output = event.outputBuffer.getChannelData(0);
      this.renderRsp1Audio(output);
      this.applyRsp1Squelch(output);
    };
    node.connect(gain);
    gain.connect(this.context.destination);
    this.rsp1AudioNode = node;
    this.rsp1AudioGain = gain;
  }

  private applyRsp1Squelch(output: Float32Array): void {
    if (this.rsp1SquelchDb <= -119.5) return;
    let energy = 0;
    for (let index = 0; index < output.length; index += 1) energy += output[index] * output[index];
    const levelDb = 20 * Math.log10(Math.max(1.0e-6, Math.sqrt(energy / Math.max(1, output.length))));
    const targetGain = levelDb >= this.rsp1SquelchDb ? 1 : 0;
    const rate = targetGain > this.rsp1SquelchGain ? 0.32 : 0.08;
    this.rsp1SquelchGain += (targetGain - this.rsp1SquelchGain) * rate;
    for (let index = 0; index < output.length; index += 1) output[index] *= this.rsp1SquelchGain;
  }

  private renderRsp1Audio(output: Float32Array): void {
    const source = this.rsp1Source;
    const inputRate = this.rsp1SampleRate;
    const outputRate = this.context?.sampleRate ?? 48_000;
    if (!source || inputRate <= 0) {
      output.fill(0);
      return;
    }
    const nativeAudioRate = source.getNativeAudioSampleRate();
    if (nativeAudioRate > 0) {
      this.renderNativeRsp1Audio(output, source, nativeAudioRate, outputRate);
      return;
    }
    this.rsp1UsingNativeAudio = false;
    const samplesPerOutput = inputRate / outputRate;
    const exactInputCount = output.length * samplesPerOutput + this.rsp1AudioSampleRemainder;
    const inputCount = Math.min(RSP1_AUDIO_INPUT_LIMIT, Math.max(1, Math.floor(exactInputCount)));
    this.rsp1AudioSampleRemainder = exactInputCount - inputCount;
    const sampleWindow = source.getSampleWindow();
    if (!sampleWindow) {
      output.fill(0);
      return;
    }

    let endSample = this.rsp1AudioEndSample === null ? sampleWindow.newestSample : this.rsp1AudioEndSample + inputCount;
    if (endSample > sampleWindow.newestSample) {
      output.fill(0);
      return;
    }
    if (endSample - inputCount < sampleWindow.oldestSample) endSample = sampleWindow.newestSample;
    const iq = source.getFrameEndingAt(inputCount, endSample);
    if (!iq) {
      this.rsp1AudioEndSample = null;
      output.fill(0);
      return;
    }
    this.rsp1AudioEndSample = endSample;
    const demodCount = deriveRsp1DemodulationCount(
      this.rsp1Demodulation,
      inputCount,
      output.length,
      outputRate,
      this.rsp1DemodulationBandwidthHz
    );
    const processingRate = inputRate * demodCount / inputCount;
    const dcPole = Math.exp((-2 * Math.PI * 10) / processingRate);
    const effectiveOffsetHz = this.rsp1DemodulationOffsetHz - this.rsp1LoOffsetHz;
    const phaseStep = (2 * Math.PI * effectiveOffsetHz) / processingRate;
    const stepCos = Math.cos(phaseStep);
    const stepSin = Math.sin(phaseStep);
    let oscillatorI = Math.cos(this.ssbPhase);
    let oscillatorQ = Math.sin(this.ssbPhase);

    // Low-pass by averaging IQ into the demodulator's required bandwidth
    // before running magnitude/phase detection. This prevents multi-MS/s
    // atan2/hypot work from blocking the renderer's animation frame.
    for (let sample = 0; sample < demodCount; sample += 1) {
        const start = Math.floor((sample * inputCount) / demodCount);
        const end = Math.max(start + 1, Math.floor(((sample + 1) * inputCount) / demodCount));
        let sumI = 0;
        let sumQ = 0;
        for (let input = start; input < end; input += 1) {
          sumI += iq[input * 2];
          sumQ += iq[input * 2 + 1];
        }
        const scale = 1 / (end - start);
        let i = sumI * scale;
        let q = sumQ * scale;

        // Remove the hardware LO/DC component before translating the wanted
        // channel back to zero. Filtering after the mixer would erase a real
        // signal located exactly on the logical VFO frequency.
        if (this.rsp1DcRemove) {
          const filteredI = i - this.dcPreviousI + dcPole * this.dcFilteredI;
          const filteredQ = q - this.dcPreviousQ + dcPole * this.dcFilteredQ;
          this.dcPreviousI = i;
          this.dcPreviousQ = q;
          this.dcFilteredI = filteredI;
          this.dcFilteredQ = filteredQ;
          i = filteredI;
          q = filteredQ;
        }
        if (effectiveOffsetHz !== 0) {
          const mixedI = i * oscillatorI + q * oscillatorQ;
          q = q * oscillatorI - i * oscillatorQ;
          i = mixedI;
          const nextI = oscillatorI * stepCos - oscillatorQ * stepSin;
          oscillatorQ = oscillatorQ * stepCos + oscillatorI * stepSin;
          oscillatorI = nextI;
        }
        switch (this.rsp1Demodulation) {
          case 'am': this.rsp1DemodBuffer[sample] = Math.hypot(i, q) - 0.45; break;
          case 'nfm':
          case 'wfm': {
            const phaseDelta = Math.atan2(this.fmPreviousI * q - this.fmPreviousQ * i, this.fmPreviousI * i + this.fmPreviousQ * q);
            this.fmPreviousI = i;
            this.fmPreviousQ = q;
            this.rsp1DemodBuffer[sample] = phaseDelta * processingRate / (2 * Math.PI * (this.rsp1Demodulation === 'wfm' ? 75_000 : 5_000));
            break;
          }
          case 'usb': this.rsp1DemodBuffer[sample] = i + q; break;
          case 'lsb': this.rsp1DemodBuffer[sample] = i - q; break;
          case 'cw': this.rsp1DemodBuffer[sample] = i; break;
        }
    }
    if (effectiveOffsetHz !== 0) {
      const phase = this.ssbPhase + phaseStep * demodCount;
      this.ssbPhase = phase > Math.PI * 2 || phase < -Math.PI * 2 ? phase % (Math.PI * 2) : phase;
    }

    if (demodCount >= output.length) {
      for (let out = 0; out < output.length; out += 1) {
        const start = Math.floor((out * demodCount) / output.length);
        const end = Math.max(start + 1, Math.floor(((out + 1) * demodCount) / output.length));
        let sum = 0;
        for (let sample = start; sample < end; sample += 1) sum += this.rsp1DemodBuffer[sample];
        output[out] = Math.tanh((sum / (end - start)) * 2.2);
      }
      return;
    }

    for (let out = 0; out < output.length; out += 1) {
      const position = (out * (demodCount - 1)) / Math.max(1, output.length - 1);
      const left = Math.floor(position);
      const right = Math.min(demodCount - 1, left + 1);
      const value = this.rsp1DemodBuffer[left] + (this.rsp1DemodBuffer[right] - this.rsp1DemodBuffer[left]) * (position - left);
      output[out] = Math.tanh(value * 2.2);
    }
  }

  private renderNativeRsp1Audio(output: Float32Array, source: Rsp1Source, inputRate: number, outputRate: number): void {
    if (!this.rsp1UsingNativeAudio) {
      this.rsp1UsingNativeAudio = true;
      this.rsp1AudioSampleRemainder = 0;
      this.fmPreviousI = 0;
      this.fmPreviousQ = 0;
    }
    const samplesPerOutput = inputRate / outputRate;
    const exactInputCount = output.length * samplesPerOutput + this.rsp1AudioSampleRemainder;
    const inputCount = Math.min(RSP1_AUDIO_INPUT_LIMIT, Math.max(1, Math.floor(exactInputCount)));
    this.rsp1AudioSampleRemainder = exactInputCount - inputCount;
    const iq = source.readNativeAudioIq(inputCount);
    if (!iq) {
      output.fill(0);
      return;
    }

    const demodCount = deriveRsp1DemodulationCount(
      this.rsp1Demodulation,
      inputCount,
      output.length,
      outputRate,
      this.rsp1DemodulationBandwidthHz
    );
    const processingRate = inputRate * demodCount / inputCount;
    for (let sample = 0; sample < demodCount; sample += 1) {
      const start = Math.floor((sample * inputCount) / demodCount);
      const end = Math.max(start + 1, Math.floor(((sample + 1) * inputCount) / demodCount));
      let sumI = 0;
      let sumQ = 0;
      for (let input = start; input < end; input += 1) {
        sumI += iq[input * 2];
        sumQ += iq[input * 2 + 1];
      }
      const scale = 1 / (end - start);
      const i = sumI * scale;
      const q = sumQ * scale;
      switch (this.rsp1Demodulation) {
        case 'am': this.rsp1DemodBuffer[sample] = Math.hypot(i, q) - 0.45; break;
        case 'nfm':
        case 'wfm': {
          const phaseDelta = Math.atan2(this.fmPreviousI * q - this.fmPreviousQ * i, this.fmPreviousI * i + this.fmPreviousQ * q);
          this.fmPreviousI = i;
          this.fmPreviousQ = q;
          this.rsp1DemodBuffer[sample] = phaseDelta * processingRate / (2 * Math.PI * (this.rsp1Demodulation === 'wfm' ? 75_000 : 5_000));
          break;
        }
        case 'usb': this.rsp1DemodBuffer[sample] = i + q; break;
        case 'lsb': this.rsp1DemodBuffer[sample] = i - q; break;
        case 'cw': this.rsp1DemodBuffer[sample] = i; break;
      }
    }

    if (demodCount >= output.length) {
      for (let out = 0; out < output.length; out += 1) {
        const start = Math.floor((out * demodCount) / output.length);
        const end = Math.max(start + 1, Math.floor(((out + 1) * demodCount) / output.length));
        let sum = 0;
        for (let sample = start; sample < end; sample += 1) sum += this.rsp1DemodBuffer[sample];
        output[out] = Math.tanh((sum / (end - start)) * 2.2);
      }
      return;
    }

    for (let out = 0; out < output.length; out += 1) {
      const position = (out * (demodCount - 1)) / Math.max(1, output.length - 1);
      const left = Math.floor(position);
      const right = Math.min(demodCount - 1, left + 1);
      const value = this.rsp1DemodBuffer[left] + (this.rsp1DemodBuffer[right] - this.rsp1DemodBuffer[left]) * (position - left);
      output[out] = Math.tanh(value * 2.2);
    }
  }

  getLatestFrame(frameSize: number): Float32Array | null {
    if (!this.running || !this.analyser) {
      return null;
    }

    const analyser = this.analyser;
    if (frameSize <= 0 || frameSize > analyser.fftSize) {
      return null;
    }

    analyser.getFloatTimeDomainData(this.analysisBuffer);

    let out = this.frameCache.get(frameSize);
    if (!out) {
      out = new Float32Array(frameSize);
      this.frameCache.set(frameSize, out);
    }

    const start = analyser.fftSize - frameSize;
    out.set(this.analysisBuffer.subarray(start));
    return out;
  }

  getLatestIqFrame(frameSize: number): Float32Array | null {
    if (!this.running || this.currentSource !== 'rsp1') {
      return null;
    }
    return this.rsp1Source?.getLatestFrame(frameSize) ?? null;
  }

  getIqFrameEndingAt(frameSize: number, endSample: number): Float32Array | null {
    if (!this.running || this.currentSource !== 'rsp1') return null;
    return this.rsp1Source?.getFrameEndingAt(frameSize, endSample) ?? null;
  }

  getIqSampleWindow(): { oldestSample: number; newestSample: number } | null {
    if (!this.running || this.currentSource !== 'rsp1') return null;
    return this.rsp1Source?.getSampleWindow() ?? null;
  }

  hasNativeRsp1Dsp(): boolean {
    return this.running && this.currentSource === 'rsp1' && (this.rsp1Source?.hasNativeDsp() ?? false);
  }

  getRsp1GainDb(): number | undefined {
    return this.rsp1Source?.currentGainDb;
  }

  getRsp1HardwareVersion(): number {
    return this.running && this.currentSource === 'rsp1' ? this.rsp1Source?.getHardwareVersion() ?? 0 : 0;
  }

  takeNativeRsp1SpectrumFrames(): Rsp1NativeSpectrumFrame[] {
    if (!this.running || this.currentSource !== 'rsp1') return [];
    return this.rsp1Source?.takeNativeSpectrumFrames() ?? [];
  }

  async pauseContext(): Promise<void> {
    if (this.context && this.context.state === 'running') {
      await this.context.suspend();
    }
  }

  async resumeContext(): Promise<void> {
    if (this.context && this.context.state !== 'running') {
      await this.context.resume();
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.clearSource();
  }

  private async clearSource(): Promise<void> {
    if (this.rsp1Source) {
      await this.rsp1Source.disconnect();
      this.rsp1Source = null;
      this.rsp1SampleRate = 0;
      this.rsp1LoOffsetHz = 0;
      this.rsp1AudioEndSample = null;
      this.rsp1AudioSampleRemainder = 0;
      this.rsp1UsingNativeAudio = false;
    }
    if (this.rsp1AudioNode) {
      this.rsp1AudioNode.disconnect();
      this.rsp1AudioNode.onaudioprocess = null;
      this.rsp1AudioNode = null;
    }
    if (this.rsp1AudioGain) {
      this.rsp1AudioGain.disconnect();
      this.rsp1AudioGain = null;
    }
    if (this.sourceHandle) {
      try {
        this.sourceHandle.stop();
      } catch {
        // Source may already be stopped.
      }
      this.sourceHandle = null;
    }

    if (this.microphoneStream) {
      this.microphoneStream.getTracks().forEach((track) => track.stop());
      this.microphoneStream = null;
    }
  }

  getSampleRate(): number {
    return this.currentSource === 'rsp1' || this.currentSource === 'esp-sdr' ? this.rsp1SampleRate : this.context?.sampleRate ?? 0;
  }

  getSource(): AudioSourceKind {
    return this.currentSource;
  }

  isRunning(): boolean {
    return this.running;
  }

  async destroy(): Promise<void> {
    await this.stop();

    if (this.context) {
      const context = this.context;
      this.context = null;
      this.inputGain = null;
      this.analyser = null;
      await context.close();
    }
  }
}
