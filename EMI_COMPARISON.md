# EMI Comparison – SolidStateSDR

[Erste Messung am LP10](MEASUREMENT_PROCEDURE.md)

## Betrieb unter Windows

Bestehende Entwicklungsumgebung mit Node, MSVC und SDRplay API verwenden. Im Projektstamm in PowerShell:

    npm.cmd ci
    npm.cmd run rsp1:build
    npm.cmd run rsp1:selftest
    npm.cmd test
    npm.cmd run desktop:prepare
    npm.cmd run desktop:run

desktop:run baut das Frontend und startet Electron. Keine zweite Bridge starten. Der Messmodus braucht den neuen nativen Helfer und die zugehörige lokale Bridge. Dies ist kein Update einer bereits kopierten portablen EXE.

## Bedienung

Normalen Empfang stoppen, EMI Comparison öffnen. Neues Projekt, Profil, Plan und Wiederholungen wählen. Vor dem Sperren Zustände, Messposition, Abstand, Frequenz, Span, Gain und Skala prüfen. Live dient zum Einrichten. A/B misst abwechselnd, A/B/A prüft die Rückkehr, A/B/A/B enthält zwei Paare je Zyklus, Multi-State bezieht weitere Zustände ein. Hintergrund einmal separat. Pro Schritt bestätigen. Wiederholen ersetzt nur die aktive Zuordnung, nicht die ursprüngliche Aufnahme.

Für den Vergleich zwei unterschiedliche Zustände wählen. In Spektrum und Differenz denselben Marker benutzen, um die Auswahl zoomen. Streuung zeigt die Spanne der Durchlaufmittel, kein Konfidenzintervall. Wasserfall nach Aufnahmeabschnitten lesen: Wechsel und Wartezeiten sind keine Messdaten. Expert View für Einzelmessungen und Rohdaten. Projekt über Open local project im selben Profil laden. IndexedDB ist kein Backup. Einstellungen zur Ansicht liegen getrennt. Export vor Löschen des Profils; kein Cloud-Dienst.

## Verfahren und Grenzen

* Nativer Zero-IF-Pfad des RSP1, manuelle LNA-Stufe und Gain Reduction, AGC aus. Konfiguration und gemeldete Gerätewerte werden geprüft; kein unabhängiges Auslesen physischer Register. Ein ADC-Nahbereichswert am digitalen Anschlag ist ein Warnhinweis, kein sicherer Nachweis analoger Übersteuerung.
* Abtastung je nach Span 2, 3, 6 oder 10 MS/s. Der sichtbare Span ist nicht die analoge Nutzbandbreite. Ziel wenn möglich um rund 11 kHz gegen LO verschoben. Bei vollem 10-MHz-Span kein Platz dafür. Referenzmarker sind Suchhilfen.
* Komplexes IQ bezogen auf digitalen Vollbereich. Binleistung = |FFT(w·x)|² / (Σw)², ohne einseitigen Faktor zwei. Binbreite Fs/N, ENBW = Fs·Σw²/(Σw)², bei Hann etwa 1,5 Bins. dBFS pro Bin, keine Leistungsdichte. Außerhalb der Binmitte sind Fensterverluste möglich.
* Pro Durchlauf lineare Leistungsmittel, Populationsstreuung, Minimum, Maximum/Peak Hold und empirische P05/50/95/99. Lokaler Median benachbarter Bins ohne zentrale Bins ist eine Näherung des Rauschbodens. Durchlaufmittel pro Zustand gleich gewichtet. Δ = 10 log10(A/B), Leistungsverhältnis = 10^(Δ/10). Bandvergleich aus Summen derselben Bins; gemeinsame Fensterfaktoren kürzen sich. Hintergrund wird nicht subtrahiert.
* Für Gruppen und Bandwert werden weniger als zwei Bins LO-Abstand sowie Abstände ab halber Analogbandbreite oder 0,49 Fs ausgeschlossen. Rohkurven können diese Bereiche zeigen. Gleiche Richtung und höchstens zwei Bins Abstand verbinden Treffer. Nur bei vollständigem Plan, mindestens zwei Durchläufen je verglichenem Zustand, getrennten Min-Max-Bereichen und Betrag größer als beide Streubreiten sowie mindestens der gewählten Schwelle (Standard 3 dB). Keine statistische Signifikanz. Unvollständige Reihen können Vorabwerte zeigen.
* Peaks, breite Gruppen, Kämme, mögliche Harmonische, Periodizität, intermittierende Signale und Verschiebungen sind Suchhinweise. Lastabhängigkeit erfordert kontrollierte Lastwechsel. Keine Quellenidentifikation, keine Aussagen über Audio, Spannung, Feldstärke oder Normerfüllung.
* 8 FFT-Fenster/s bis 65 536, sonst 4/s, nicht überlappend. Keine lückenlose Zeitaufnahme: kurze Impulse können fehlen. Zeitbasis über Samplepositionen; unerwartete Lücken gesondert prüfen. Optionales SigMF enthält ausschließlich die erfassten IQ-Fenster (ci16_le), nicht den Zeitraum dazwischen. Keine kontinuierliche Wiedergabe als unveränderte Zeitreihe. Pro Aufnahme 1–300 s, maximal 384 MiB. Große Reihen zusätzlich durch Speicher und lokale Quote begrenzt.
* Speicherung linearer Float32-FFT-Daten, CSV für numerische Auswertung, JSON für Metadaten. Bei verdichteter Darstellung Spaltenmaxima statt aller Bins. PNG HD/4K, SVG (Wasserfall eingebettet), PDF mit Rasterseiten, 4K-Übersicht. Englische Abbildungen; einige technische UI-Texte bleiben Englisch.

## Änderungen

- src/App.tsx: Einstieg und Rückkehr. src/emi/EmiComparison.tsx und emi.css: Bedienung und Ergebnisansicht.
- src/emi/model.ts: Plan, Raster, Qualitätsregeln. capture.worker.ts und store.ts: Erfassung und lokale Archivierung. analysis.ts und analysis.test.ts: Auswertung und Tests. plots.ts und export.ts: Diagramme und Berichte.
- src/sdr/Rsp1NativeProtocol.ts und tools/rsp1-bridge.mjs: Messpakete, Sitzungssteuerung, Fehler beim Schließen der Steuerleitung abfangen.
- tools/rsp1-direct/native_dsp.hpp, native_dsp.cpp und rsp1_direct.cpp: optionaler Messpfad, FFT-Leistung, IQ-Fenster, Status und Lückenerkennung.
- EMI_COMPARISON.md und MEASUREMENT_PROCEDURE.md: Verfahren und Arbeitsablauf.

## Verifikation in dieser Arbeitskopie

Produktionsbuild und nativer Build erfolgreich. Desktop-Bundle der Bridge erstellt (esbuild warnt zu import.meta im CJS-Fallback; Desktop setzt den Helferpfad explizit). Keine portable EXE getestet. 121 Tests in 33 Dateien bestanden, davon acht EMI-Tests; Suite enthält auch ältere Testkopien. Nativer Selbsttest valid=1, keine Capture- oder Display-Drops. Synthetischer FFT-Benchmark 16/32/64/128/256 Ki-Punkte ungefähr 3/7/13/29/56 ms. Kein Hardware-Durchsatznachweis.

Isolierte Browserprüfung mit synthetischen Testdaten: Layout 1920×1080 und 390 px Breite, Worker, Speicherung, CSV, SVG, 4K-PNG und PDF (9 Seiten). Bei 65 536 Punkten und 30 s: 240/240 Frames, 41 943 360 Byte FFT-Daten, ca. 33,75 s inklusive Verarbeitung, JS-Heap-Stichprobe ca. 131 MB (kein Spitzenwert). Größter zusätzlicher Timerverzug in zwei Einzelversuchen vor/nach Auslagerung der Speicherung 430/226 ms. Keine Echtzeitgarantie.

Electron mit Produktionsfrontend: Messansicht geöffnet, Fehleranzeige und Rückkehr zu RX geprüft. Nativer Verbindungsversuch: **ERROR no RSP device found**. Kein erreichbarer RSP1. Keine reale LP10-Messung, keine Bestätigung der tatsächlichen Verstärkung, Übersteuerungserkennung oder Langzeitstabilität am Gerät.
