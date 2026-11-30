# SolidStateSDR — ergänzende Windows- und Hardware-Notizen

## ESP32-S3: Zephyr über natives USB (Windows)

Für **Source → ESP-SDR · native USB** ist **Zephyr · WinUSB** voreingestellt.
Der I/Q-Datenpfad verwendet WinUSB
und Electron-IPC, keinen COM-Port und keine Netzwerk-Bridge. COM6 dient bei
dieser Firmware nur zum Flashen im ROM-Downloadmodus.

Die Anzeige **USB I/Q rate** gibt die komplexe I/Q-Rate am PC an. Sie ist
nicht die interne ADC-/DAC-Rate und kein Messwert für die HF-Bandbreite.
Das TX Lab kann eine kurze I/Q-Probe aus dem laufenden Zephyr-Empfang
übernehmen. Die Funktionen der früheren USB-Serial-Firmware bleiben
unter **Legacy · USB serial** verfügbar; deren Burst- und PSRAM-Befehle
sind nicht Teil dieses WinUSB-Pfads.

```powershell
npm.cmd run esp-sdr:build
& .\tools\esp-sdr\esp_sdr.exe --zephyr-probe
& .\tools\esp-sdr\esp_sdr.exe --zephyr-check-rx
npm.cmd run desktop:run
```

Die Geräteabfrage startet weder RX noch TX. `--zephyr-check-rx` empfängt
kurz I/Q über USB und schaltet den Empfang anschließend aus. Die TX-Attribute
in der Geräteabfrage beschreiben Firmwarefähigkeiten, keine Messung. Fosphor
erfordert für jede TX-Sitzung eine neue Bestätigung zur abgeschirmten
Laborumgebung und einen separaten Klick auf **TX Start**. Beim Start der App,
beim Verbinden und beim Upload wird nicht gesendet.

Auf dem ESP32-S3 Rev. 0.2 wurden bei jeder der sechs angebotenen USB-Raten
(15.625, 31.25, 62.5, 125, 250 und 500 kS/s) 16.320 komplexe Samples gelesen;
danach meldete das Gerät jeweils `OFF`. Das ist ein kurzer Funktionstest,
kein Nachweis von verlustfreiem Dauerbetrieb oder maximaler HF-Bandbreite.

## Experimentelles ESP32-S3 TX Lab

Der Reiter **TX Lab** ist in der Operator-Leiste erreichbar. Während er offen
ist, bleibt eine bereits gestartete Empfangssitzung aktiv. Der Labortab wird
beim ersten Öffnen geladen. Der I/Q-Vergleich läuft in einem eigenen Worker.

- **Waveform** erzeugt Referenzton, Dual-Tone, AM, FM, ASK, FSK, BPSK und QPSK.
  Sample-Rate, Amplitude, Tonfrequenz, FM-/FSK-Hub und Symbolrate sind je nach
  Modus einstellbar. Die Schlüsselungsmodi nutzen rechteckige Symbole.
  Das Spektrum, die Konstellation, die I/Q-Zeitreihe und die 99-%-Bandbreite
  beschreiben das digitale Signal. Die eingetragene Mittenfrequenz ist ein
  Referenzwert für den Export.
- **Save I/Q and metadata** speichert die erzeugten Werte exakt als
  Little-Endian Float32 mit verschachtelten I- und Q-Werten (`.cf32`) und
  daneben die Parameter als JSON. Der digitale Puffer ist auf 65.536 komplexe
  Samples begrenzt.
- **Digital loopback** vergleicht die Referenz mit denselben Werten nach
  Binärkodierung und Dekodierung. **Compare RX file** liest CF32, CS8 oder
  ESP-CAP16. Dazu die tatsächliche Sample-Rate der Datei eintragen.
  **Compare ESP RX capture** fordert in einer aktiven ESP-Empfangssitzung eine
  kurze IQS-Aufnahme an. Die Referenzrate muss der dezimierten Empfangsrate
  entsprechen. Die Aufnahme unterbricht den Live-Empfang kurz. Der Vergleich
  verwendet einen zusammenhängenden Abschnitt der Aufnahme.
- Die Auswertung liefert den normierten komplexen Korrelationspeak, den
  relativen Versatz in Samples, Frequenzversatz, Phasendrift, RMS-Phasenfehler
  und RMS-Wellenform-EVM. Phase und EVM werden nach Anpassung von Verstärkung
  und linearer Phase berechnet. Bei schwacher oder mehrdeutiger Korrelation
  bleiben diese Ergebnisse leer. Die Auswertung setzt gleiche Sample-Raten,
  ausreichende Überlappung und einen kleinen anfänglichen Frequenzversatz
  voraus. Eine absolute Hardwarelatenz setzt einen gemeinsamen Trigger oder
  eine gemeinsame Zeitreferenz voraus.

**Stand mit der Legacy-Firmware.** Windows meldete einen ESP32-S3 auf COM6. Die native
Geräteabfrage bestätigte `S3SDR 6 burst 16380`, `TRANSPORT USB 0` und
ESP-SDR-Firmware mit RX-Funktionen. Ein bereits von Fosphor belegter Port
liefert seine Firmwaredaten aus der aktiven Sitzung. Die Auswahl unterscheidet
den RX-Port von einem separaten TX-Kandidaten. Ein zweites Gerät war beim
Test nicht vorhanden.

Im Legacy-Serial-Pfad bleiben TX Start/Stop, HF-Freigabe und kalibrierte Sendeleistung deaktiviert.
Meldet die HSRX1-Firmware auch `HSPSRAM`, ist **Device buffer and generator** verfügbar: Eigene I/Q-Dateien
oder ein auf dem ESP erzeugter Referenzton werden ausschließlich im PSRAM
gespeichert. Die angegebenen Abtastraten beschreiben die digitalen Daten.
COM6 stellt keinen freigegebenen TX-Befehl für I/Q bereit.
Der [ESPARGOS-Stand](https://github.com/ESPARGOS/esp-sdr) dokumentiert RX.
Die [Zephyr-Variante](https://github.com/cyber-murmel/esp-sdr-zephyr/blob/main/apps/osmosdr/README.rst)
verwendet eine andere USB-Vendor-Schnittstelle. Der
[lozaning-Fork](https://github.com/lozaning/ESP32SDR) dokumentiert Träger-Keying,
aber keine phasensteuerbare Ausgabe mit dem dort beschriebenen DAC-Pfad. Ein
geräteseitiger Stop bei Host-Timeout und Verbindungsabbruch ist Voraussetzung
für eine aktive TX-Anbindung. HF-Ausgabe, Phasenkohärenz und gemeinsamer
RX/TX-Betrieb wurden nicht gemessen.

**Zephyr über WinUSB:** RX zuerst stoppen. Im **TX Lab** das Zephyr-Gerät
auswählen und die eigene erzeugte Wellenform oder eine Datei auswählen.
Für eine Datei das Format und die tatsächliche Rate unter RX comparison
angeben. Es gibt kein Resampling. TX-Mittenfrequenzen sind auf ganze MHz
beschränkt. Der Gain-Index ist keine kalibrierte Leistungsangabe.

- **USB I/Q streaming:** wiederholt die ausgewählte Testwellenform bis Stop
  oder Zeitlimit. Die Host-I/Q-Rate ist 15,625 bis 250 kS/s; Zephyr
  interpoliert auf den internen 40-MS/s-DAC.
- **Buffered:** bis 65.520 komplexe Samples werden vor der Ausgabe in PSRAM
  gespeichert und per CRC geprüft. Wiedergabe in begrenzten SRAM-Bursts bei
  40 oder 80 MS/s. Zwischen mehreren Bursts gibt es Umschaltpausen.
- **Burst / Loop:** 256 bis 16.380 komplexe Samples, jeweils bei 40 oder
  80 MS/s. Burst spielt einmal, Loop wiederholt bis Stop oder Zeitlimit.

**Verify upload without HF** lädt nur Daten hoch; der Assistent hat damit
den PSRAM-Upload auf dem Board geprüft, keinen manuellen HF-Test ausgeführt.
Die USB-Übertragung ist kein Nachweis der tatsächlichen DAC-Ausgabe oder
der Abschaltung während einer HF-Sitzung.

```powershell
Set-Location C:\development\fosphor-webgl-fosphor-native
npm.cmd run esp-sdr:build
npm.cmd test -- src/dsp/TxLab.test.ts
npm.cmd run desktop:run
```

## Legacy: ESP-SDR auf COM6 per USB-Serial

Die Quelle **ESP-SDR · native USB** verwendet einen eigenen C++20-Helfer
(`tools/esp-sdr/esp_sdr.exe`) mit Windows-Serial-API. Kein Web Serial und keine
SDRplay-API sind fuer diese Quelle erforderlich. Die Desktop-App nutzt
Electron-IPC statt einer Netzwerk-Bridge. Das WebGL-Frontend bleibt gleich:

```text
ESP32-S3 / COM6 -> native USB-Serial-Erfassung (2 Mbaud)
 -> SPC1-Frames mit On-Device-FFT / CRC32-Pruefung
 -> C++: Frequenzorientierung, Hann-Pegelumrechnung, Peaks, Zeitstempel
 -> RSPF-Binaerframes über Electron-IPC -> Spectrum / Waterfall
```

Dieser Pfad wurde mit `S3SDR 6 burst 16380` auf COM6 getestet. Er unterstuetzt
16/40/80 MS/s, 256/512/1024/2048 FFT-Bins, Tuning in ganzen MHz und
Hardware-AGC oder manuelle PHY-Gain-Indizes 0 bis 82 (keine dB-Werte).
Die Sample-Raten gelten fuer den Empfaenger im ESP32, nicht fuer den
USB-Rohdaten-Durchsatz. Es werden kompakte Spektren uebertragen.

Der Empfaenger ist fuer den Bereich um 2,4 GHz bestimmt. Die Firmware nimmt
100 bis 6000 MHz an, garantiert dort aber keinen PLL-Lock. Der Standard ist
2442 MHz / 16 MS/s / 2048 Bins / Hardware-AGC. **ESP FFT** verwendet Hann
und bietet Mittelwert- und Maximaldetektor. **Native IQ DSP + audio** verwendet
dezimiertes I/Q für den nativen FFT- und Audiopfad. Unter **Advanced** stehen
analoge Bandbreite, Feinoffset, DC-Modi, Dual-Core, Telemetrie, GPIO und
begrenzte Burst-, Ring- und IQS-Datei-Aufnahmen zur Verfügung.

```powershell
Set-Location C:\development\fosphor-webgl-fosphor-native
npm.cmd run esp-sdr:build
npm.cmd run esp-sdr:check
npm.cmd run desktop:run
```

Im Fenster **Source -> ESP-SDR · native USB**, **COM6**, dann **Start**.
Ein anderes Programm darf COM6 dabei nicht geöffnet halten. Die beschriebenen
ESP-Funktionen sind für die Desktop-App vorgesehen; der RSP1-Pfad bleibt
separat.

Der native Build benoetigt MSVC mit C++20-Unterstuetzung und verwendet die von
`vswhere` gefundene Installation. Auf diesem Rechner wurde MSVC aus Visual
Studio 2019 verwendet. Es gibt keine neue npm-Abhaengigkeit. Der Helfer wird
mit statischer C++-Runtime gebaut und durch `desktop:build` mit eingepackt.
Vor dem Paketbau den Helfer mit `esp-sdr:build` erzeugen.

### Interne I/Q-Aufzeichnung

Mit **ESP-SDR · native USB** gewählt, Live-RX stoppen und unter **Advanced →
High-speed I/Q recording** die Gerätefähigkeiten abfragen. **SRAM burst**
speichert einen zusammenhängenden Block mit bis zu 16.380 Samples bei
16, 40 oder 80 MS/s. **PSRAM · segmented bursts** (HSRX1) sammelt
mehrere Blöcke vor dem USB-Download. Die Pausen zwischen den Blöcken werden
markiert. Die genaue Zahl nicht erfasster Samples ist darin unbekannt.
80 MS/s bedeuten 320 MB/s bei vier Byte pro Sample; PSRAM-Aufnahme in
Segmenten ist kein Nachweis für kontinuierliches Schreiben mit dieser Rate.

Für einen längeren zusammenhängenden SRAM-Ausschnitt gibt es im
bestehenden RX-Diagnosebereich **Capture contiguous ring banks**.
Dieser Modus nutzt bis zu drei SRAM-Bänke; die Firmware meldet die
tatsächliche Samplezahl pro Bank, statt eine feste Blocklänge anzunehmen.

Der Export behält die ADC-Wörter unverändert: 32 Bit Little-Endian,
I in Bit 0–9, invertiertes Q in Bit 10–19, PHY-Metadaten in Bit 20–31.
Die gleichnamige `.json` enthält Rate, Frequenz, Blockgrenzen, CRC-Prüfstatus,
SHA-256 und Firmwarekennung. Wo vorhanden, stammen die Zeitmarken von der
Geräteuhr und umschließen jeweils den Capture-Aufruf. Sie sind keine extern
synchronisierten Sample-Zeitstempel. USB-Durchsatz und ADC-Rate sind
unterschiedliche Werte; die nutzbare analoge Bandbreite ist nicht gemessen.

Native Diagnose ohne TX-Ausgabe (Live-RX vorher stoppen):

```powershell
Set-Location C:\development\fosphor-webgl-fosphor-native
& .\tools\esp-sdr\esp_sdr.exe --hs-info COM6
& .\tools\esp-sdr\esp_sdr.exe --hs-info COM6 8000000
```

Die zweite Abfrage setzt HSRX1 voraus und testet PSRAM mit einem Schreib-
und Lesemuster. Sie misst weder ADC-DMA noch DAC-Durchsatz.

Im Dauerbetrieb beendet der Helfer einen Stream vor einem Steuerbefehl oder
einer Einzelaufnahme und wartet auf die Endmeldung der Firmware. Alternativ
sind begrenzte Erfassungsläufe auswählbar. Die 50-Zeilen/s-Zeitachse markiert
fehlende Zeilen. Bei CRC-Fehlern, USB-Abbruch oder verlorener Rahmengrenze
bricht der Helfer mit Fehler ab. Stop oder Fensterschließen gibt COM6 frei.

`esp-sdr:check` prueft am echten Geraet alle 12 Rate-/FFT-Kombinationen,
Live-Tuning/Gain, fortschreitende Zeitstempel, variable Spektraldaten und
vollstaendige Frames bis zum sauberen Shutdown. Das beweist den Datenpfad,
nicht absolute RF-Pegelkalibrierung oder garantierten PLL-Lock.

Eine lokale Spektrum- und Wasserfallanzeige im Stil von Fosphor. Die Anwendung
läuft vollständig im Browser und verwendet React, TypeScript, Web Audio und
WebGL2. Falls WebGL2 nicht verfügbar ist, wird automatisch ein Canvas2D-Renderer
verwendet.

## Windows-Voraussetzungen

- Windows 10 oder Windows 11
- Node.js 20.19 oder neuer (Node.js 22 LTS empfohlen)
- Ein aktueller Browser mit WebGL2 und Web Audio, zum Beispiel Edge oder Chrome
- Für die Mikrofonquelle: ein Audiogerät und erteilte Mikrofonberechtigung

Für die reine Browser-Demo werden Visual Studio, MSVC, CMake und vcpkg nicht
benötigt. Der RSP1-Pfad enthält dagegen einen nativen C++-Helfer, der mit MSVC
gegen die installierte SDRplay API gebaut wird.

Versionen prüfen (PowerShell):

```powershell
node --version
npm --version
```

## Installation und Entwicklung unter Windows

In PowerShell:

```powershell
Set-Location C:\development\fosphor-webgl-fosphor-native
npm ci
npm run typecheck
npm run dev
```

Danach `http://127.0.0.1:5173/` in Edge oder Chrome öffnen. Der Entwicklungsserver
bindet absichtlich nur an die lokale Loopback-Adresse und ist nicht aus dem
Netzwerk erreichbar.

Zum ersten Funktionstest unter **Source** zunächst `Sine` auswählen und `Start`
drücken. Oben muss `WebGL2` (oder auf älteren Systemen `Canvas2D Fallback`)
erscheinen. Für `Microphone` muss die Browserabfrage bestätigt werden. Die Quelle
`Local File` verarbeitet eine lokale Audiodatei ausschließlich im Browser und
lädt sie nicht hoch.

## Produktions-Build und lokaler Start

```powershell
Set-Location C:\development\fosphor-webgl-fosphor-native
npm ci
npm run build
npm run preview -- --host 127.0.0.1 --port 4173
```

Das Ergebnis liegt in `dist\`. Die Vorschau ist unter
`http://127.0.0.1:4173/` erreichbar. `index.html` nicht direkt per Doppelklick
öffnen: ES-Module und Web-Audio-Berechtigungen benötigen einen HTTP-Ursprung.

## Portable Windows-EXE

Die bestehende React/WebGL-Web-App kann als einzelne portable Windows-EXE
gebaut werden. Das Desktopfenster, die Web-Runtime, die lokale WebSocket-Bridge,
`rsp1_direct.exe` und `sdrplay_api.dll` werden mitgeliefert. Fuer den Start der
fertigen EXE sind weder Node.js noch ein separater Browser oder Vite-Server
erforderlich. Fuer echten RSP1-Empfang muss der SDRplay-Systemtreiber auf dem
Windows-PC installiert sein.

```powershell
Set-Location C:\development\fosphor-webgl-fosphor-native
npm.cmd ci
npm.cmd run desktop:build
```

Das Ergebnis ist:

```text
C:\development\fosphor-webgl-fosphor-native\release-exe\SolidStateSDR-1.0.0-portable.exe
```

Die EXE per Doppelklick starten. Der erste Start kann einige Sekunden dauern,
weil die portable Laufzeit in ein temporaeres Verzeichnis entpackt wird. Die
integrierte Bridge bindet ausschliesslich an `127.0.0.1:8765` und wird beim
Schliessen des Fensters zusammen mit einem eventuell laufenden RSP1-Helfer
beendet.

## Verfügbare Befehle

| Befehl | Zweck |
| --- | --- |
| `npm run dev` | Vite-Entwicklungsserver auf `127.0.0.1:5173` |
| `npm run typecheck` | TypeScript-Prüfung ohne Ausgabe |
| `npm run build` | TypeScript-Prüfung und optimierter Build nach `dist\` |
| `npm run preview` | Lokale Vorschau des Produktions-Builds |
| `npm run desktop:run` | Web-App im lokalen Desktopfenster starten |
| `npm run desktop:build` | Portable Windows-EXE nach `release-exe\` bauen |

## Fehlerbehebung unter Windows

- **PowerShell blockiert `npm.ps1`:** `npm.cmd ci` bzw. `npm.cmd run dev`
  verwenden oder die lokale PowerShell-Ausführungsrichtlinie prüfen.
- **Mikrofon startet nicht:** In Windows unter *Datenschutz und Sicherheit >
  Mikrofon* den Zugriff für Desktop-Apps aktivieren und die Berechtigung für
  `127.0.0.1` im Browser zurücksetzen/erteilen.
- **Kein WebGL2:** Grafiktreiber aktualisieren und Hardwarebeschleunigung im
  Browser aktivieren. Die Anwendung sollte andernfalls `Canvas2D Fallback`
  anzeigen.
- **Port belegt:** Einen anderen Port verwenden, z. B.
  `npm run dev -- --port 5174`.
- **`npm ci` endet mit `EPERM` bei einer `.node`-Datei:** Einen noch laufenden
  Vite-Server mit `Ctrl+C` beenden, danach `npm ci` erneut ausführen. Windows
  sperrt native Node-Module, solange der zugehörige Prozess läuft.
- **Veraltete oder inkonsistente Pakete:** `node_modules` nicht kopieren;
  stattdessen immer `npm ci` aus der eingecheckten `package-lock.json` ausführen.

## Validierter Windows-Stand

Geprüft mit Windows, Node.js 24.13.1 und npm 11.8.0:

- reproduzierbare Installation mit `npm ci`
- `npm run typecheck`
- `npm run build` mit Vite 8.1.5
- `npm audit` ohne bekannte Schwachstellen
- Produktionsserver liefert HTTP 200 auf `127.0.0.1:4173`
- Browserlaufzeit erkennt WebGL2, rendert zwei Canvas-Flächen mit 60 FPS und
  erzeugt keine Console-Warnungen oder -Fehler

Die Mikrofonfunktion ist abhängig von der lokalen Windows-/Browser-Berechtigung
und muss deshalb auf dem Zielgerät interaktiv bestätigt werden.

## Android-App

Das Repository enthält ein natives Capacitor-Android-Projekt unter `android\`.
Die App-ID lautet `de.cybermunkeh.fosphor`; unterstützt wird Android 7 (API 24)
oder neuer. WebGL2, lokale Audiodateien und Mikrofoneingabe laufen innerhalb der
Android System WebView. Die Mikrofonberechtigung ist im Manifest eingetragen und
wird beim ersten Start der Mikrofonquelle abgefragt.

Voraussetzungen:

- Node.js 22 oder neuer
- Android Studio 2025.2.1 oder neuer
- Android SDK Platform 36 und Android SDK Build-Tools

Web-Assets bauen und in das Android-Projekt kopieren:

```powershell
Set-Location C:\development\fosphor-webgl-fosphor-native
npm ci
npm run android:sync
```

Android Studio öffnen:

```powershell
npm run android:open
```

Debug-APK über die Kommandozeile erstellen:

```powershell
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
npm run android:build
```

Die APK liegt anschließend unter
`android\app\build\outputs\apk\debug\app-debug.apk`. Nach jeder Änderung an
React, TypeScript oder CSS muss vor einem nativen Build erneut
`npm run android:sync` ausgeführt werden.

### Lokal validierter Android-Stand

- Capacitor-Android-Projekt erfolgreich erzeugt
- TypeScript-, Vite- und Capacitor-Sync erfolgreich
- Gradle 8.14.3 startet mit dem Android-Studio-JDK 21
- `RECORD_AUDIO` und `INTERNET` sind im Android-Manifest enthalten

Auf dem geprüften Rechner fehlt derzeit die Android-SDK-Installation. In Android
Studio unter **Tools > SDK Manager** mindestens **Android SDK Platform 36**,
**Android SDK Build-Tools** und **Android SDK Platform-Tools** installieren.
Danach `ANDROID_HOME` wie oben setzen und `npm run android:build` erneut ausführen.

## SDRplay RSP1

Die Quelle **SDRplay RSP1** greift über einen mitgelieferten nativen
Windows-Helfer direkt auf die SDRplay API zu. `rsp_tcp` wird nicht benötigt.
Die lokale WebSocket-Brücke reicht kompakte binäre DSP-Ergebnisse an Browser
oder Android-WebView weiter. Rohes Empfangs-I/Q verlässt den nativen Prozess im
normalen RSP1-Pfad nicht mehr.

### Control Plane und Data Plane

Der RSP1-Pfad trennt Hardwaresteuerung und Signaldaten:

```text
Control Plane
UI: Center Frequency / Sample Rate / Gain Reduction
  -> Rsp1ControlPlane
  -> WebSocket-Nachricht type=control
  -> nativer Helfer
  -> SDRplay API / RSP1

Data Plane
RSP1-I/Q-Callback
  -> vorallokierte, lock-free SPSC-Capture-Queue (128 x 16.384 komplexe Samples)
  -> nativer C++20-DSP-Thread: DC / Fenster / FFT / Pegel / Peaks
  -> separater Output-Thread mit begrenzter Display-Queue
  -> RSPF-Binärframe über stdout und WebSocket
  -> Rsp1Source: maximal drei aktuelle Spectrum-Frames
  -> WebGL/WebGPU-Frontend: direkte U8-Textur-Uploads für Spectrum und Waterfall

Audio-DSP
nativer I/Q-DC-Blocker / Mischer / dezimiertes S16-I/Q
  -> RSPF-Audioframe
  -> AudioEngine: AM / NFM / WFM / USB / LSB / CW auf 48/192 kS/s
  -> Audioausgabe
```

Der SDRplay-Callback führt nur zwei `memcpy`-Operationen in feste Puffer aus;
er wartet weder auf FFT, Pipe/WebSocket noch auf die Oberfläche. Bei Rückstau
werden vollständige Display-Frames verworfen, niemals die Callback-Thread
blockiert. Der Browser behält den bisherigen JS-I/Q-Pfad nur als
Kompatibilitäts-Fallback, falls er keine `RSPF`-Frames erhält.

Demodulationsmodus, FFT, Fenster, Pegelskala und die native Frequenzverschiebung
werden als `type=dsp` sofort an die Engine gesendet. Palette und
Wasserfall-Darstellung bleiben reine Frontend-Einstellungen. Umgekehrt
verarbeitet die Hardware-Control-Plane keine FFT- oder Darstellungsbefehle.

Oben stehen ausschließlich die RSP1-Hardwareparameter Center Frequency, Gain
Reduction und Sample Rate. Alle DSP- und Darstellungswerte befinden sich in der
ausblendbaren Settings-Seitenleiste und werden sofort angewendet.

Zusätzlich unterstützt der native Pfad die direkten SDRplay-Hardwarefelder
`LNA state`, `AGC`, `IF type`, `LO mode`, `DC/IQ correction` sowie die
RSP1A-spezifischen Schalter `Bias-T`, `RF notch` und `DAB notch`. Nicht
passende RSP1A-Optionen werden auf einem originalen RSP1 still ignoriert.
Wechsel von Sample Rate, Gain oder den erweiterten Hardwarefeldern laufen jetzt
ohne Bridge-Neustart durch denselben Live-Update-Pfad.

**DC Remove** befindet sich unter **Receiver DSP**, ist standardmaessig aktiv
und wird ohne Neustart angewendet. Fuer das Spektrum entfernt die Engine den
komplexen Mittelwert je FFT-Fenster; fuer Audio arbeitet vor dem Mischer ein
sampleratenabhaengiger 10-Hz-I/Q-DC-Blocker. Die hardwareseitige DC- und
IQ-Korrektur der SDRplay API bleibt davon unabhaengig aktiv. Die VFO-Position
bleibt über die Labels ober- und unterhalb des Wasserfalls sichtbar, ohne eine
Linie oder ein Dreieck in die Signaldaten zu zeichnen.

Die Wasserfallzeit ist samplebasiert und verwendet eine feste sichtbare
Echtzeitskala von 50 Zeilen/s beziehungsweise 20 ms pro Zeile. Sample Rate und
FFT verändern daher nicht mehr die Scrollgeschwindigkeit. Der Sample-Hop wird
als `Samplerate / 50` berechnet; FFT-Größe und Samplerate bestimmen weiterhin
FFT-Fensterdauer, Fenster-/Hop-Verhältnis und Bin-Breite. Bei 2 MS/s und FFT
16384 sind das 40.000 Samples Hop, 8,192 ms FFT-Fenster, 40,96 % Fenster-/Hop-
Verhältnis und 122,07 Hz pro Bin. Die GPU-Historie enthält bei allen derzeit
unterstützten FFT-Größen exakt 1.000 Zeilen beziehungsweise 20 Sekunden. Die
Sidebar zeigt diese Werte und verworfene Zeilen live an.
Die Display-Queue der Engine hat acht Frames; der WebSocket-Rückstau ist auf
512 KiB begrenzt. Datenlücken werden als Wasserfall-Lücken gezählt, nicht als
kontinuierliche Samples rekonstruiert.

1. SDRplay API/Driver installieren.
2. Den RSP1 per USB an den Windows-PC oder Raspberry Pi anschließen.
3. Den nativen Helfer einmal bauen und anschließend die Brücke starten:

```powershell
Set-Location C:\development\fosphor-webgl-fosphor-native
npm ci
npm run rsp1:build
npm run rsp1:selftest
npm run rsp1:benchmark
npm run rsp1:bridge
```

In der Web-App **SDRplay RSP1** auswählen. Für eine lokale Desktop-Nutzung gelten
die Vorgabe `ws://127.0.0.1:8765`. Anschließend
Mittenfrequenz, Samplerate und Gain einstellen und **Start** drücken.

Für Android müssen Telefon und Bridge-PC im selben vertrauenswürdigen LAN sein.
Die Brücke mit LAN-Bindung starten:

```powershell
$env:RSP1_BRIDGE_HOST = '0.0.0.0'
npm run rsp1:bridge
```

In der Android-App als Bridge-URL `ws://<IP-DES-PC>:8765` eintragen. Port 8765
nur im privaten Netzwerk freigeben; die Brücke besitzt absichtlich keine
Internet-Authentifizierung.

Der native Helfer verarbeitet die 16-Bit-I/Q-Callbacks der SDRplay API. Pro
Spectrum-Zeile überträgt er einen stabilen 28-Byte-Header, 16 Byte Metadaten
sowie aktuelle und Peak-Pegel als je ein U8-Array. Für Audio überträgt er
dezimiertes, kanalverschobenes S16-I/Q (WFM maximal 192 kS/s, die übrigen Modi
maximal 48 kS/s). Das Frontend führt dadurch weder eine RSP1-FFT noch die
Float32-zu-U8-Konvertierung aus und zeigt weiterhin den kompletten
Empfangsbereich von `Mittenfrequenz - Samplerate/2` bis
`Mittenfrequenz + Samplerate/2` an.
