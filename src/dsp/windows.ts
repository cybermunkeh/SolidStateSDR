export type WindowFunctionType = 'hann' | 'hamming' | 'blackman' | 'blackmanHarris' | 'nuttall' | 'flatTop' | 'bartlett' | 'kaiser' | 'tukey' | 'gaussian' | 'cosine' | 'lanczos' | 'welch' | 'rectangular';

function besselI0(value: number): number {
  let sum = 1;
  let term = 1;
  const half = value * value * 0.25;
  for (let k = 1; k <= 12; k += 1) {
    term *= half / (k * k);
    sum += term;
  }
  return sum;
}

export function createWindow(size: number, type: WindowFunctionType): Float32Array {
  const window = new Float32Array(size);
  const denominator = Math.max(1, size - 1);

  for (let i = 0; i < size; i += 1) {
    const phase = (2 * Math.PI * i) / denominator;

    if (type === 'rectangular') {
      window[i] = 1;
    } else if (type === 'cosine') {
      window[i] = Math.cos(Math.PI * (i / denominator - 0.5));
    } else if (type === 'lanczos') {
      const x = 2 * i / denominator - 1;
      window[i] = Math.abs(x) < 1e-8 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    } else if (type === 'welch') {
      const x = (i - denominator * 0.5) / (denominator * 0.5);
      window[i] = 1 - x * x;
    } else if (type === 'gaussian') {
      const x = (i - denominator * 0.5) / (0.4 * denominator * 0.5);
      window[i] = Math.exp(-0.5 * x * x);
    } else if (type === 'tukey') {
      const x = i / denominator;
      const alpha = 0.25;
      window[i] = x < alpha * 0.5
        ? 0.5 * (1 + Math.cos(Math.PI * (2 * x / alpha - 1)))
        : x <= 1 - alpha * 0.5 ? 1 : 0.5 * (1 + Math.cos(Math.PI * (2 * x / alpha - 2 / alpha + 1)));
    } else if (type === 'bartlett') {
      window[i] = 1 - Math.abs((i - denominator * 0.5) / (denominator * 0.5));
    } else if (type === 'kaiser') {
      const ratio = (2 * i) / denominator - 1;
      window[i] = besselI0(8.6 * Math.sqrt(Math.max(0, 1 - ratio * ratio))) / besselI0(8.6);
    } else if (type === 'hamming') {
      window[i] = 0.54 - 0.46 * Math.cos(phase);
    } else if (type === 'flatTop') {
      const second = 2 * phase;
      const third = 3 * phase;
      const fourth = 4 * phase;
      window[i] = 0.21557895 - 0.41663158 * Math.cos(phase) + 0.277263158 * Math.cos(second)
        - 0.083578947 * Math.cos(third) + 0.006947368 * Math.cos(fourth);
    } else if (type === 'blackmanHarris') {
      window[i] = 0.42323 - 0.49755 * Math.cos(phase) + 0.07922 * Math.cos(2 * phase);
    } else if (type === 'nuttall') {
      window[i] = 0.355768 - 0.487396 * Math.cos(phase) + 0.144232 * Math.cos(2 * phase)
        - 0.012604 * Math.cos(3 * phase);
    } else if (type === 'blackman') {
      window[i] = 0.42 - 0.5 * Math.cos(phase) + 0.08 * Math.cos(2 * phase);
    } else {
      window[i] = 0.5 * (1 - Math.cos(phase));
    }
  }

  return window;
}
