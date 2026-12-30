# SolidStateSDR

**[Download the latest release](https://github.com/cybermunkeh/SolidStateSDR/releases/latest)** · [Practical guide: radio, near-field probes, interference and audio waterfalls](docs/release-1.1.0.md)

SolidStateSDR is a real-time spectrum analyzer for **audio, radio reception and electromagnetic interference (EMI)**. Use the same spectrum and waterfall to find a hum in a recording, follow a radio transmission or compare the noise produced by two power supplies.

| What do you want to measure? | What you need | Where to start |
| --- | --- | --- |
| Sound, line signals or recordings | Microphone, USB audio interface, line input or audio file | **Audio input** or **Audio file** in the browser or desktop app |
| Radio signals | SDRplay RSP1 and a suitable antenna | **SDRplay RSP1** in the Windows app |
| Local interference on a device | RSP1 and a suitable passive near-field probe | **Near field** for locating signals, **EMI Comparison** for repeated tests |
| Activity around 2.4 GHz | ESP32-S3 with compatible firmware | **ESP-SDR**; transport and capabilities depend on firmware |

## Audio analysis without an SDR

Choose **Audio input → Show devices**, grant access and select a microphone, line input or USB interface. Choose a mono mix or inspect the left and right channels separately. Use **Audio file** to loop a recording and inspect the same passage with different settings. The self-hosted web app processes audio on the visitor’s computer; audio samples are not uploaded to the server.

- **Full range:** survey the available spectrum, read peak and RMS levels in dBFS and locate the strongest visible frequency bin.
- **Hum:** inspect 0–500 Hz for a 50 or 60 Hz component and its harmonics. Compare a laptop running on battery with the same setup connected to its charger.
- **Speech:** focus on 0–8 kHz to see how speech changes over time and whether a narrow whine persists through pauses.
- **Tone:** use a flat-top FFT window to compare steady test-tone amplitudes between channels.
- **Transients:** use a short FFT window to separate clicks and see whether they recur at regular intervals.

The profile sets the FFT size, window, display range and meter timing. Adjust peak/RMS duration, DC removal and frequency scale as needed. The frequency zoom changes the view, not the meter bandwidth. Check the reported input processing before comparing takes: automatic gain, echo cancellation or noise suppression can change the signal. Digital levels are not calibrated sound pressure levels.

## What the waterfall reveals

The spectrum shows the current distribution of energy across frequency. The waterfall, also called a spectrogram, stacks successive spectra with the newest at the top. Color represents level. A persistent tone draws a vertical line, a short broadband click can leave a horizontal streak, and a changing pitch produces a sloping trace.

For example, two recordings may have similar peak levels while one contains a repeating click and the other a continuous buzz. The waterfall preserves their timing, which a peak-hold curve alone cannot show. Freeze and zoom to inspect an event. Use longer FFT windows to separate nearby tones and shorter windows to resolve timing. Keep the same level and color scales when comparing sources.

## Radio reception

Connect an antenna, select the receiver and tune to a known station. Choose WFM for broadcast FM, AM for AM stations, NFM for narrowband FM, or USB/LSB for single-sideband signals. Set the sample rate for the span you want to observe and the demodulator bandwidth for the station you want to hear. Zooming the display does not increase the captured bandwidth.

Use the waterfall to follow intermittent transmissions, spot neighboring signals or observe frequency drift. If strong stations appear to generate extra lines across the band, increase gain reduction and check whether those lines disappear before attributing them to external interference.

## Near-field probing and repeatable EMI comparisons

**Locate a source.** In the Windows app, use an RSP1 with manual gain and a passive near-field probe. Track a candidate peak, lock its frequency and set a reference. Move the probe over the enclosure, connectors or cable runs while keeping height and orientation consistent. The optional level tone provides feedback while you watch the probe. Record points on the map and export CSV.

**Compare operating states.** Fix the probe in place. Record a background reference and alternate between two conditions, such as a switching supply and a disconnected power bank. Change one variable at a time. Repeat A/B or A/B/A/B to check whether the difference follows the device state. Use multi-state measurements to examine Ethernet or load changes separately.

**Read the result.** Overlay spectra, inspect the differential spectrum and compare waterfall sections. Positive differences indicate more received power in A; negative differences indicate more in B. Review run-to-run variation and overload or missing-data warnings before drawing conclusions. Export figures, PDF reports, CSV and JSON for review.

These are comparative measurements, not an EMC certification test. Probe coupling depends on geometry. A receiver-input voltage estimate is not the voltage on a circuit trace. An RF difference alone does not demonstrate audible distortion.

[Measurement procedure](MEASUREMENT_PROCEDURE.md) · [Calculation methods and limitations](EMI_COMPARISON.md) · [Web hosting and device access](WEB.md)

## Hardware compatibility and experimental features

| Source | Connection | Capabilities and limits |
| --- | --- | --- |
| SDRplay RSP1 | Windows native helper and local RSP1 bridge | Live RX, hardware tuning and gain, spectrum, waterfall and supported demodulation. Requires the SDRplay API/driver and SDK from the vendor. |
| ESP32-S3 with ESPARGOS-derived Legacy firmware | Native Espressif USB serial COM port | Live RX spectrum and I/Q, gain and tuner controls, device capture and PSRAM workflows where firmware advertises them. A CH343 UART can flash/configure the board but does not support the continuous spectrum stream. |
| ESP32-S3 with compatible esp-sdr-zephyr firmware | WinUSB and local Electron IPC; no network bridge | Live RX at 15.625–500 kS/s over USB. A compatible firmware with the SolidStateSDR TX extension additionally exposes manual USB streaming, buffered, burst and loop playback. |
| Software sources | Browser or desktop UI | Synthetic and local audio inputs for operating the visualizer without supported radio hardware. |

USB I/Q rates are not the internal ADC/DAC rate or usable RF bandwidth. Zephyr TX streaming takes 15.625–250 kS/s over USB and interpolates to the 40 MS/s internal DAC. Stored modes select 40 or 80 MS/s. Buffered playback has gaps at SRAM bank boundaries. The gain index is not calibrated in dBm. ESP32-S3 is half-duplex.

The TX Lab generates tones, AM/FM, ASK/FSK and PSK test signals, displays spectrum, constellation and time-domain plots, and exports CF32 with metadata. It also accepts supported recorded I/Q and compares waveforms using correlation, frequency/phase metrics and EVM. Digital uploads and USB transport were tested without RF. On-air output and physical stop behavior require separate validation; manual TX is for authorized signals in a shielded or conducted laboratory setup. Connection, startup and upload do not initiate transmission.

### Bluetooth Classic Channel Monitor (receive only)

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

#AudioAnalysis #Spectrogram #Waterfall #FFT #NearField #EMI #EMC #InterferenceDetection #SDR #SoftwareDefinedRadio #SpectrumAnalyzer #SDRplay #EspSDR #ESP32S3 #WebUSB #DigitalSignalProcessing
