import { AudioSourceKind } from '../types';
import { createPinkNoiseBuffer } from './PinkNoise';

export interface TestSignalHandle {
  output: AudioNode;
  stop: () => void;
}

const TEST_GAIN = 0.33;

function createWhiteNoiseBuffer(context: AudioContext, durationSeconds = 2): AudioBuffer {
  const length = Math.max(1, Math.floor(context.sampleRate * durationSeconds));
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const data = buffer.getChannelData(0);

  for (let i = 0; i < length; i += 1) {
    data[i] = Math.random() * 2 - 1;
  }

  return buffer;
}

function createGainNode(context: AudioContext, value: number): GainNode {
  const gain = context.createGain();
  gain.gain.value = value;
  return gain;
}

export function createTestSignal(
  context: AudioContext,
  kind: Exclude<AudioSourceKind, 'microphone' | 'file' | 'rsp1' | 'esp-sdr'>
): TestSignalHandle {
  if (kind === 'sine') {
    const osc = context.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = 1000;

    const gain = createGainNode(context, TEST_GAIN);
    osc.connect(gain);
    osc.start();

    return {
      output: gain,
      stop: () => {
        osc.stop();
        osc.disconnect();
        gain.disconnect();
      }
    };
  }

  if (kind === 'multitone') {
    const sum = createGainNode(context, 1);
    const oscillators: OscillatorNode[] = [];
    const partialGains: GainNode[] = [];

    const frequencies = [330, 1000, 2700, 6200];
    frequencies.forEach((freq) => {
      const osc = context.createOscillator();
      const gain = createGainNode(context, TEST_GAIN / frequencies.length);
      osc.type = 'sine';
      osc.frequency.value = freq;
      osc.connect(gain);
      gain.connect(sum);
      osc.start();
      oscillators.push(osc);
      partialGains.push(gain);
    });

    return {
      output: sum,
      stop: () => {
        oscillators.forEach((osc) => {
          osc.stop();
          osc.disconnect();
        });
        partialGains.forEach((gain) => gain.disconnect());
        sum.disconnect();
      }
    };
  }

  if (kind === 'sweep') {
    const osc = context.createOscillator();
    osc.type = 'sine';

    const gain = createGainNode(context, TEST_GAIN);
    osc.connect(gain);

    const period = 4;
    const lowHz = 40;
    const highHz = 16000;
    let nextStart = context.currentTime;

    const scheduleSweeps = (): void => {
      while (nextStart < context.currentTime + 8) {
        osc.frequency.setValueAtTime(lowHz, nextStart);
        osc.frequency.exponentialRampToValueAtTime(highHz, nextStart + period * 0.92);
        osc.frequency.exponentialRampToValueAtTime(lowHz, nextStart + period);
        nextStart += period;
      }
    };

    scheduleSweeps();
    const timerId = window.setInterval(scheduleSweeps, 500);
    osc.start();

    return {
      output: gain,
      stop: () => {
        window.clearInterval(timerId);
        osc.stop();
        osc.disconnect();
        gain.disconnect();
      }
    };
  }

  const bufferSource = context.createBufferSource();
  const gain = createGainNode(context, kind === 'pinkNoise' ? TEST_GAIN * 1.4 : TEST_GAIN);
  bufferSource.buffer = kind === 'pinkNoise' ? createPinkNoiseBuffer(context) : createWhiteNoiseBuffer(context);
  bufferSource.loop = true;
  bufferSource.connect(gain);
  bufferSource.start();

  return {
    output: gain,
    stop: () => {
      bufferSource.stop();
      bufferSource.disconnect();
      gain.disconnect();
    }
  };
}
