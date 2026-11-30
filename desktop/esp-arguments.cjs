function espArguments(config) {
  const esp = config.esp ?? {};
  const port = String(esp.port ?? 'COM6');
  if (port !== 'WINUSB' && !/^COM[1-9]\d{0,3}$/.test(port)) throw new Error('Invalid ESP-SDR transport.');
  const values = [esp.mhz ?? 2442, esp.sampleRate ?? 16000000, esp.bins ?? 2048, esp.gainIndex ?? -1,
    config.dsp?.minDb ?? -100, config.dsp?.maxDb ?? -25,
    esp.bandwidthMhz ?? 0, esp.offsetKhz ?? 0, esp.detector ?? 0, esp.dcMode ?? 1, esp.dualMode ?? 1,
    esp.stride ?? 1, esp.unitsPerFrame ?? 1, esp.telemetry === false ? 0 : 1, esp.durationMs ?? 500, esp.lpfCode ?? -1,
    esp.mode === 'iq' ? 1 : 0, esp.decimation ?? 128, esp.bits ?? 8, esp.shift ?? 7, esp.iqMode ?? 0];
  if (!values.every(Number.isFinite)) throw new Error('Invalid ESP-SDR settings.');
  const window = String(config.dsp?.windowFunction ?? 'hann');
  const demod = String(config.dsp?.demodulation?.mode ?? 'wfm');
  if (!/^[a-zA-Z]+$/.test(window) || !/^(am|nfm|wfm|lsb|usb|cw)$/.test(demod)) throw new Error('Invalid DSP selection.');
  const tail = [config.dsp?.demodulation?.bandwidthHz ?? 180000, config.dsp?.demodulation?.offsetHz ?? 0, config.dsp?.demodulation?.dcRemove ? 1 : 0];
  if (!tail.every(Number.isFinite)) throw new Error('Invalid DSP parameters.');
  if (port === 'WINUSB') {
    const rate = esp.sampleRate ?? 125000;
    if (![15625, 31250, 62500, 125000, 250000, 500000].includes(rate)) throw new Error('Invalid Zephyr USB I/Q rate.');
    const mhz = esp.mhz ?? 2442;
    const bandwidth = (esp.bandwidthMhz ?? 0) * 1e6;
    return [port, ...[Math.round(mhz * 1e6), rate, esp.bins ?? 2048, esp.gainIndex ?? -1,
      config.dsp?.minDb ?? -100, config.dsp?.maxDb ?? -25, bandwidth].map(String), window, demod, ...tail.map(String)];
  }
  return [port, ...values.map(String), window, demod, ...tail.map(String)];
}
module.exports = { espArguments };
