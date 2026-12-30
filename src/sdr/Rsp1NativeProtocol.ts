export const RSP1_NATIVE_FRAME_MAGIC = 0x46505352;
export const RSP1_NATIVE_FRAME_VERSION = 1;
export const RSP1_NATIVE_FRAME_HEADER_BYTES = 28;
export const RSP1_NATIVE_SPECTRUM_PREFIX_BYTES = 16;
export const RSP1_NATIVE_AUDIO_PREFIX_BYTES = 8;

export type Rsp1NativeFrame = Rsp1NativeSpectrumFrame | Rsp1NativeAudioIqFrame;

export interface Rsp1NativeSpectrumFrame {
  type: 'spectrum';
  endSample: number;
  sampleRate: number;
  fftSize: number;
  gapRowsBefore: number;
  droppedCaptureSamples: number;
  droppedDisplayFrames: number;
  power?: Float32Array;
  snapshot?: Int16Array;
  rail?: boolean;
  normalized: Uint8Array;
  peaks: Uint8Array;
}

export interface Rsp1NativeAudioIqFrame {
  type: 'audioIq';
  endSample: number;
  sampleRate: number;
  iq: Int16Array;
}

function safeEndSample(view: DataView): number | null {
  const endSample = Number(view.getBigUint64(12, true));
  return Number.isSafeInteger(endSample) ? endSample : null;
}

export function parseRsp1NativeFrame(buffer: ArrayBuffer): Rsp1NativeFrame | null {
  if (buffer.byteLength < RSP1_NATIVE_FRAME_HEADER_BYTES) return null;
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== RSP1_NATIVE_FRAME_MAGIC) return null;
  if (view.getUint16(4, true) !== RSP1_NATIVE_FRAME_VERSION) return null;

  const frameType = view.getUint16(6, true);
  const payloadBytes = view.getUint32(8, true);
  if (payloadBytes !== buffer.byteLength - RSP1_NATIVE_FRAME_HEADER_BYTES) return null;
  const endSample = safeEndSample(view);
  if (endSample === null) return null;
  const sampleRate = view.getUint32(20, true);
  const payloadOffset = RSP1_NATIVE_FRAME_HEADER_BYTES;

  if (frameType === 1) {
    if (payloadBytes < RSP1_NATIVE_SPECTRUM_PREFIX_BYTES) return null;
    const fftSize = view.getUint32(payloadOffset, true);
    const flags = view.getUint32(24, true);
    const iq = Boolean(flags & 2);
    const measured = payloadBytes === RSP1_NATIVE_SPECTRUM_PREFIX_BYTES + fftSize * (iq ? 10 : 6);
    if (iq && !measured) return null;
    if (fftSize < 2 || (measured ? fftSize % 2 !== 0 : payloadBytes !== RSP1_NATIVE_SPECTRUM_PREFIX_BYTES + fftSize * 2)) return null;
    const valuesOffset = payloadOffset + RSP1_NATIVE_SPECTRUM_PREFIX_BYTES;
    return {
      type: 'spectrum',
      endSample,
      sampleRate,
      fftSize,
      gapRowsBefore: view.getUint32(payloadOffset + 4, true),
      droppedCaptureSamples: view.getUint32(payloadOffset + 8, true),
      droppedDisplayFrames: view.getUint32(payloadOffset + 12, true),
      ...(measured ? { power: new Float32Array(buffer, valuesOffset + fftSize * 2, fftSize) } : {}),
      ...(iq ? { snapshot: new Int16Array(buffer, valuesOffset + fftSize * 6, fftSize * 2) } : {}),
      rail: Boolean(flags & 1),
      normalized: new Uint8Array(buffer, valuesOffset, fftSize),
      peaks: new Uint8Array(buffer, valuesOffset + fftSize, fftSize)
    };
  }

  if (frameType === 2) {
    if (payloadBytes < RSP1_NATIVE_AUDIO_PREFIX_BYTES) return null;
    const complexSamples = view.getUint32(payloadOffset, true);
    const audioSampleRate = view.getUint32(payloadOffset + 4, true);
    if (complexSamples === 0 || payloadBytes !== RSP1_NATIVE_AUDIO_PREFIX_BYTES + complexSamples * 4) return null;
    return {
      type: 'audioIq',
      endSample,
      sampleRate: audioSampleRate || sampleRate,
      iq: new Int16Array(buffer, payloadOffset + RSP1_NATIVE_AUDIO_PREFIX_BYTES, complexSamples * 2)
    };
  }

  return null;
}
