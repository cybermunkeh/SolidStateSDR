# SolidStateSDR

**[Download the latest release](https://github.com/cybermunkeh/SolidStateSDR/releases/latest)** · [Practical guide: radio, near-field probes, interference and audio waterfalls](docs/release-1.1.0.md)

Use the Windows application with a local receiver or host the static web build for visitors to analyze their own audio inputs and files. See [Web setup](WEB.md), [EMI Comparison](EMI_COMPARISON.md) and [the measurement procedure](MEASUREMENT_PROCEDURE.md).

SolidStateSDR is a Windows-first software-defined radio workstation with a GPU-rendered spectrum and waterfall, a native C++ I/Q processing path, and an experimental ESP32-S3 transmit lab. The UI uses React and TypeScript; Electron connects it to hardware through local IPC.

## Receiver and transmit support

| Source | Connection | Capabilities and limits |
| --- | --- | --- |
| SDRplay RSP1 | Windows native helper and local RSP1 bridge | Live RX, hardware tuning and gain, spectrum, waterfall and supported demodulation. Requires the SDRplay API/driver and SDK from the vendor. |
| ESP32-S3 with ESPARGOS-derived Legacy firmware | Native Espressif USB serial COM port | Live RX spectrum and I/Q, gain and tuner controls, device capture and PSRAM workflows where firmware advertises them. A CH343 UART can flash/configure the board but does not support the continuous spectrum stream. |
| ESP32-S3 with compatible esp-sdr-zephyr firmware | WinUSB and local Electron IPC; no network bridge | Live RX at 15.625–500 kS/s over USB. A compatible firmware with the SolidStateSDR TX extension additionally exposes manual USB streaming, buffered, burst and loop playback. |
| Software sources | Browser or desktop UI | Synthetic and local audio inputs for operating the visualizer without supported radio hardware. |

USB I/Q rates are not the internal ADC/DAC rate or usable RF bandwidth. Zephyr TX streaming takes 15.625–250 kS/s over USB and interpolates to the 40 MS/s internal DAC. Stored modes select 40 or 80 MS/s. Buffered playback has gaps at SRAM bank boundaries. The gain index is not calibrated in dBm. ESP32-S3 is half-duplex.

The TX Lab generates tones, AM/FM, ASK/FSK and PSK test signals, displays spectrum, constellation and time-domain plots, and exports CF32 with metadata. It also accepts supported recorded I/Q and compares waveforms using correlation, frequency/phase metrics and EVM. Digital uploads and USB transport were tested without RF. On-air output and physical stop behavior require separate validation; manual TX is for authorized signals in a shielded or conducted laboratory setup. Connection, startup and upload do not initiate transmission.

## Bluetooth Classic Channel Monitor (receive only)

In the desktop app, stop normal RX and open **Channel Monitor**. Select all
79 channels or one channel, set the minimum interval between tunes and the
activity threshold, and start monitoring. The firmware must advertise
the Zephyr Channel Monitor extension; Legacy serial does not provide it.

The device measures 8,192 I/Q samples per observation at 16 MS/s after a
settling delay, then uses a 512-point FFT to estimate energy in the 1 MHz
channel. Only the result is returned over WinUSB. Gain is fixed to index 20;
values are relative dBFS, not calibrated dBm. The FFT removes mean I/Q per
window to reduce DC.

Occupancy describes sampled RF energy, not confirmed Bluetooth signals or
total airtime. The timestamped heatmap leaves unmeasured intervals blank.
The monitor does not transmit, decode packets or sample all channels at once.

## Build on Windows

Install Node.js 20.19 or later and Visual Studio C++ Build Tools. For RSP1, install the vendor SDK and runtime before building its helper.

```powershell
npm ci
npm run build
npm test
npm run esp-sdr:build
npm run desktop:run
```

Optional targets:

- `npm run dev` for browser UI development, without Electron's native USB path.
- `npm run rsp1:build` for the SDRplay helper, then `npm run rsp1:selftest`.
- `npm run desktop:build` for a portable Windows executable after building the required helpers and supplying the vendor runtime locally.
- `npm run android:build` with the Android SDK and JDK. The Capacitor app does not include the Windows native radio helpers.

On Windows, select **ESP-SDR · native USB** and then **Zephyr · WinUSB** or **Legacy · USB serial** to match the installed firmware. COM port numbers are assigned by Windows. For an RX-only check, use `node tools/esp-sdr/check-native.mjs COM6` with the actual Legacy port, or `tools\esp-sdr\esp_sdr.exe --zephyr-check-rx` for Zephyr.

## Repository inventory

- `src/` — spectrum/waterfall rendering, DSP, sources, tuning controls and TX Lab.
- `desktop/` — Electron shell, local hardware transport and IPC validation.
- `tools/esp-sdr/` — Windows serial and WinUSB helper sources and diagnostics.
- `tools/rsp1-direct/` and `tools/rsp1-bridge.mjs` — native receiver/DSP helper and local bridge.
- `android/` — Capacitor Android wrapper.
- `perf/` — performance test sources.

Firmware trees, board backups, recordings, compiled applications, local logs and vendor DLLs are not part of this source publication. Firmware foundations: [ESPARGOS esp-sdr](https://github.com/ESPARGOS/esp-sdr) and [esp-sdr-zephyr](https://github.com/cyber-murmel/esp-sdr-zephyr). Stock upstream firmware does not necessarily contain the application-specific TX or high-speed capture extensions. See the [supplementary Windows and hardware notes](docs/windows-legacy.de.md) for the development history and measured limits.

#SDR #SoftwareDefinedRadio #SpectrumAnalyzer #Waterfall #EspSDR #EspSDRZephyr #ESP32S3 #ESPARGOS #ZephyrRTOS #ESPIDF #TXLab #IQStreaming #SDRplay #WinUSB #Electron #WebGL #DigitalSignalProcessing
