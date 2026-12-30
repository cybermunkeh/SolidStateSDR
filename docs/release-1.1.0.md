# SolidStateSDR 1.1.0 — Radio reception, near-field EMI and audio analysis

Listen to a radio station, trace interference around a circuit board, or inspect a recording without a radio. SolidStateSDR combines a live spectrum with a scrolling waterfall. The spectrum shows what is present now. The waterfall shows **when it appeared, how long it lasted and whether it moved**.

## Choose a download

- **SolidStateSDR-1.1.0-portable.exe** — Windows x64 desktop application. Use this for SDRplay RSP1 reception, Near field and EMI Comparison. Install the SDRplay API and driver separately; the vendor DLL is not bundled. The native RSP1 processing path requires AVX2. The executable is unsigned.
- **SolidStateSDR-1.1.0-web.zip** — static browser application for self-hosting. Extract the contents to an HTTPS site, including the assets directory. For local testing, serve the extracted directory with a localhost web server. Do not double-click index.html. The server delivers the application; the visitor's computer processes the signals. Audio measurements require no SDR or local helper.
- **Source code** — build instructions and hardware requirements are in the README. No firmware images or device backups are included.

## Reading the waterfall

Frequency runs left to right. New lines appear at the top; older observations move down. Color represents level on the selected scale. It works with radio I/Q, microphone or line input, decoded audio files and built-in test signals, within each source's bandwidth and time resolution.

| Pattern | What to investigate |
| --- | --- |
| A narrow vertical line | A persistent carrier, whistle or fixed interference tone |
| Several evenly spaced lines | Possible harmonics or a frequency comb. Check spacing and repeat with the suspected source off. |
| A short horizontal streak | A broadband transient such as a click or switching event |
| Repeating bursts | A periodic load, pulsed signal or intermittent contact |
| A sloping or wandering trace | A sweep, drift or changing pitch |
| A broad change across the display | A noise-floor change, gain adjustment or overload. Check receiver settings first. |

A peak-hold trace remembers the highest level but not the order of events. A waterfall can show whether two tones overlap, alternate or appear only during startup. Freeze the history to inspect a brief event, zoom around it and compare with the spectrum. Use the same gain, reference level, floor and palette for before/after comparisons. Longer FFT windows separate nearby tones but smear fast events; shorter windows favor timing. A waterfall is not a continuous event recorder.

## Everyday radio reception

Select **SDRplay RSP1**, connect an antenna suitable for the band and press **Start**. Tune to a known local station. Use direct frequency entry for large moves, adjust individual digits or the tuning step for fine changes, and zoom the waterfall to separate nearby signals. Zoom does not widen the captured RF band.

Choose WFM for broadcast FM, AM for AM broadcasts, NFM for suitable narrowband FM signals, or USB/LSB for single-sideband reception. Match the demodulator bandwidth to the signal. Sample rate controls the sampled span; it is not the audio passband. Adjust gain reduction and LNA state to avoid overload. If the entire spectrum rises or new lines appear near a strong station, try more attenuation before interpreting them as additional transmitters.

## Finding interference with a near-field probe

Use the desktop RSP1 path with a suitable passive probe instead of the antenna. Select **Near field**, disable automatic gain and establish a reference away from the suspected source. Track the strongest component to locate a candidate, then lock the marker so that moving the probe does not silently change the frequency under observation.

Keep probe height, angle, cable routing and gain constant. Compare points around USB cables, converters, displays or enclosures. The level tone helps when looking at the probe instead of the screen. Record points on the map and export CSV. Rotate the probe and repeat: orientation can change coupling substantially.

The result is a relative indication of RF coupling. An uncalibrated receiver-input voltage estimate is not the voltage on a circuit trace or a field-strength measurement. A single-tone calibration does not calibrate the entire probe and cable across frequency. This is diagnostic work, not an EMC compliance test.

## Comparing power supplies and operating states

**EMI Comparison** guides a background recording and repeated A/B, A/B/A, A/B/A/B or multi-state measurements. For example, compare an audio streamer on a USB switching supply and an unplugged power bank. Fix the probe, leave Ethernet unchanged and wait until boot has finished before confirming each step. Test Ethernet separately to avoid changing two variables at once.

The overlay, differential spectrum and waterfall share the measurement context. Positive differences mean more received power in A, negative differences more in B. Mean power is computed before conversion to dB. Repeatability checks use separate runs, not overlapping FFT frames. The default 3 dB screening threshold is not a significance test. A difference in received RF power does not establish a change in audible quality, distortion or clock jitter.

Projects stay local. Export publication graphics, a PDF report, CSV and JSON. Optional SigMF IQ snapshots cover the analyzed windows, not the intervening time. Short emissions may be missed.

## Microphones, USB interfaces, line inputs and recordings

Choose **Audio input**. If device names are hidden, use **Show devices** and grant access. Select the input and mono mix, left or right channel before starting. **Audio file** loops a local recording for repeatable inspection. A system loopback must be exposed as an input by the operating system.

| Profile | FFT | Useful for |
| --- | ---: | --- |
| Full range | 8,192 | General microphone checks and background noise |
| Speech | 2,048 | Voice, sibilance and pauses in the 0–8 kHz view |
| Hum | 32,768 | Mains-related tones and their harmonics in the 0–500 Hz view |
| Tone | 16,384 | Steady test tones with a flat-top window |
| Transients | 1,024 | Clicks, short bursts and timing changes |

Try **Hum** while connecting and disconnecting a laptop charger. Watch 50 or 60 Hz and their multiples and repeat the change. With speech or music, a steady line through quiet passages can reveal a whine that a moving live spectrum makes hard to follow. Use **Transients** to see whether a click repeats at a regular interval.

Peak and RMS use a selectable time window. The displayed frequency range is a zoom, not a bandpass filter for the meters. Levels are digital dBFS, not calibrated sound pressure. The browser may resample audio or apply processing. Check the reported track settings before comparing sessions.

## ESP32-S3 and verification

Compatible Zephyr firmware exposes experimental direct WebUSB reception in supported browsers. Windows desktop also supports Legacy serial and Zephyr WinUSB. Channel Monitor measures sampled energy on the 79 Bluetooth Classic channel frequencies, not confirmed Bluetooth traffic. Experimental TX Lab is desktop-only for authorized, shielded or conducted testing.

The Windows native helpers and production frontend were built locally. The development test suite passed 126 tests, including legacy test copies. Browser checks used generated audio and virtual inputs. Physical RSP1 reception, probe accuracy, WebUSB reception on a real board and RF transmission were not verified for this release. The hosted browser build cannot directly receive from the RSP1 on Windows.

#SDR #SolidStateSDR #SDRplay #RSP1 #ESP32S3 #EspSDR #WebUSB #SpectrumAnalyzer #Waterfall #EMI #NearField #AudioAnalysis
