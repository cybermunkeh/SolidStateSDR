# Erste reale A/B-Messung mit dem LP10

1. Original-RSP1 anschließen, SDRplay API starten, andere Empfängerprogramme und den normalen RX stoppen. SolidStateSDR → **EMI Comparison**. Den Rechner möglichst unverändert betreiben. Sonde nur außen am Prüfling einsetzen.
2. Passive Sonde fixieren. Position, Abstand, Orientierung, Kabelverlauf, Last, Abspielzustand und Umgebung notieren, Aufbau fotografieren. Während der ganzen Serie weder Sonde noch Empfänger bewegen. Bei beiden Versorgungen dasselbe USB-Kabel benutzen.
3. LP10-Profil, A/B und drei Wiederholungen wählen. Für einen ersten Versuch 25 MHz, 1 MHz Span, Hann, 65 536 Punkte. Dies ist eine Suchfrequenz, keine Aussage zum Gerätetakt. Skala so wählen, dass beide Zustände sichtbar sind. IQ nur bei Bedarf aktivieren und Platz für die ganze Serie vorsehen.
4. **Connect RSP1 & lock**. Empfang und Warnungen in Live Spectrum prüfen. Bei Übersteuerung Gain Reduction erhöhen und mit neuer Serie beginnen. Bei fehlendem RSP1 nicht mit einer Ersatzquelle fortfahren.
5. Zustand 0: LP10 aus und Versorgung getrennt. Zustand bestätigen. Erst nach Stabilisierung (15 s) beginnt die Aufnahme (30 s). Speichern abwarten. Der Hintergrund ist eine Referenz, kein automatisch abzuziehender Pegel.
6. A: USB-Schaltnetzteil, Ethernet entfernt. B: nicht am Ladegerät angeschlossene Powerbank, Ethernet entfernt. Jeweils vollständig hochfahren lassen und gleichen Betriebszustand herstellen, **erst dann** bestätigen. Neustarts erkennt die Sonde nicht. Bei Neustart während der Messung abbrechen, danach denselben Schritt wiederholen.
7. Dem Plan bis zum Ende folgen, tatsächlich umstecken, nicht eine Aufnahme mehrfach verwenden. Für Ethernet zusätzlich C und D in Multi-State messen. C mit A und D mit B vergleichen, wenn nur der Ethernet-Einfluss interessiert.
8. Warnungen prüfen, fehlerhafte Schritte wiederholen. In Expert View Einzelwerte am Marker vergleichen. Orange: A stärker, Blau: B stärker. Grau ist kein Nachweis der Gleichheit. Eine einzelne Aufnahme reicht nicht zum Nachweis der Wiederholbarkeit.
9. Auffällige Frequenzen in einer neuen Serie mit engerem Span und verändertem LO überprüfen. Wandert die Linie mit dem LO, ist ein Empfängerartefakt möglich. Keine Bins unterschiedlicher Serien direkt verrechnen.
10. EMI Report → Export Publication Graphics. Zusätzlich Metadaten, CSV und Originaldaten archivieren. Bei mehreren Downloads Freigabe prüfen. Projekte im selben lokalen App-Profil erneut öffnen. Vor Veröffentlichung Fotos, Seriennummern und Notizen prüfen.

Keine kalibrierte Feldstärke, keine EMV-Konformitätsprüfung und kein Nachweis für eine Änderung der Audioqualität.
