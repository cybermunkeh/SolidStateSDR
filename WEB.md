# SolidStateSDR Web

## Hosting
Im Projektordner npm.cmd ci und npm.cmd run build ausführen. Nur den Inhalt von dist/ (index.html und assets/) auf einem statischen HTTPS-Webserver bereitstellen, auch in einem Unterverzeichnis möglich. JavaScript inklusive Worker mit korrektem JS-MIME-Typ ausliefern. Mikrofon- und USB-Zugriff für die eigene Herkunft erlauben. Die App als eigene Seite öffnen, nicht als Datei. Lokaler Test: npm.cmd run preview.

Keine serverseitige SDR-Installation. Die gehostete Version verarbeitet Audio und I/Q im Browser des Besuchers. Keine Übertragung der Samples zum Webserver. Ein konkretes öffentliches Hosting ist nicht Bestandteil des Pakets.

## Quellen
- Audio input → Start → Zugriff erlauben. Vor der ersten Freigabe ist eventuell nur System default sichtbar. Stop → Local input → gewünschten Eingang auswählen → Start. Mikrofon, Line-in, USB-Audiointerface oder Loopback müssen als Aufnahmegerät des Betriebssystems verfügbar sein. Keine automatische Aufzeichnung des Systemausgangs.
- Audio file: lokale Datei auswählen, Start. Decodierung im Speicher, Endlosschleife ohne Wiedergabe über die Lautsprecher.
- Audio measurement: Mono-Mix, links oder rechts vor Start auswählen. Rechts erfordert zwei bestätigte Kanäle. Der Browser meldet AGC, Echounterdrückung und Rauschfilter nach Start, falls verfügbar. Unknown bedeutet nicht aus.
- Profile: Full range (8192, Hann, 125 ms), Speech (2048, 8 kHz), Hum (32768, 500 Hz), Tone (16384, Flat Top), Transients (1024, 20 ms). Restore profile defaults setzt Anzeige und Messparameter zurück. Die Bandbegrenzung ist ein Anzeigezoom, kein Filter für die Pegelmessung.
- Peak und RMS beziehen sich auf die letzten 20–500 ms des gewählten Kanals vor Fensterung, höchstens 32768 Samples. Bei aktiver DC-Korrektur wird zuvor der Mittelwert des eingelesenen Blocks abgezogen. Full Scale prüft den gesamten unbereinigten Block. Keine lückenlose Spitzenwerterfassung. 0 dBFS entspricht digitaler Amplitude 1. Keine kalibrierte Spannungs- oder Schalldruckmessung. Top bin ist das stärkste sichtbare Frequenzbin ohne DC, kein interpolierter Frequenzschätzer. Die angezeigte Rate ist die des AudioContext; Resampling und geräteseitige Verarbeitung sind möglich.
- ESP-SDR · WebUSB: kompatibler Browser, Zephyr-osmosdr-Firmware und freies USB-Interface erforderlich. Einstellungen vor Start wählen. Im Gerätefenster ausschließlich das passende Board freigeben. Stop vor Änderung der HF-Parameter. Nur RX, keine Legacy-Seriell-, TX- oder Scan-Befehle. Protokolltests mit Testdaten, physischer WebUSB-Empfang nicht bestätigt.
- RSP1 und EMI Comparison benötigen weiterhin das native Backend und sind auf fremden Webhosts ausgeblendet. Desktop-Start unverändert.

## Prüfung
126 Tests bestanden. Chromium mit lokal abgefangenem HTTPS-Testursprung, WebGL2 und erzeugter 48-kHz-WAV: 1 kHz bei 0,5 Spitzenamplitude → −6,0 dBFS Peak, −9,0 dBFS RMS, stärkstes Bin 1002,0 Hz bei N=8192. Audioauswahl mit virtuellen Browsereingängen getestet. Kein Nachweis für ein bestimmtes physisches Interface oder einen öffentlichen Server.
