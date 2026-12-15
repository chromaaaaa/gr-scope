# GR Yaris Scope

Reine **Lese-App** für OBD-Daten (Android, Windows im Browser; React Native / Expo). Sie sendet nur Lese-Anfragen:
kein Codieren, kein Löschen von Fehlern, keine Stellglied-Tests, kein Flashen.

## Benutzen auf Android und Windows

**Windows (Chrome oder Edge), ohne Installation:** `windows/GR-Yaris-Scope.html` doppelklicken, fertig. Es ist eine einzige
Datei (kein Server, kein Node, keine .bat, nichts, was Windows blockiert). Den Carista vorher in den Windows-Bluetooth-Einstellungen
koppeln, in der App „Adapter per COM-Port verbinden“ wählen. Neu bauen nach Änderungen: `npm run build:windows`.
Die Web-Version nutzt Web Serial (COM-Port, klassisches Bluetooth und USB) und Web Bluetooth (nur BLE-Adapter).

**Android (APK zum Installieren):** einmal `npx eas-cli login` (kostenloses Expo-Konto), dann `npm run build:android`.
Nach ein paar Minuten gibt es einen Link zur APK, die du auf dem Handy installierst (Installation aus unbekannten Quellen erlauben).
Die APK enthält das Kotlin-Modul für klassisches Bluetooth und BLE, Expo Go wird dafür nicht gebraucht.

## Automatische Builds und Updates (GitHub)

`.github/workflows/android.yml` baut bei jedem Push auf `main` die APK und die Windows-Datei und hängt beide an ein Release
(`build-N`). Die Android-App fragt beim Start (nur wenn nicht verbunden) die neueste Release-Version ab und bietet eine neuere
zum Installieren an. Dafür muss das Repository öffentlich sein. Build-Nummer und Repository werden beim Bauen eingesetzt
(`EXPO_PUBLIC_BUILD`, `EXPO_PUBLIC_UPDATE_REPO`), lokale Entwicklungs-Builds fragen nie nach Updates.
Die APK ist mit dem Standard-Debug-Schlüssel von Expo signiert, damit Updates über die vorhandene App installiert werden. Für den
Play Store ist das nicht geeignet, für den eigenen Gebrauch reicht es.

## Entwickeln

```bash
npm install
npx expo install --check      # Paketversionen zum Expo-SDK passend machen
npm test                      # 114 Tests für den Kern, laufen ohne Auto und ohne Adapter (mit einem simulierten Adapter im Testordner)
npm run typecheck
```

Die App im Entwicklungsmodus starten:

```bash
npx expo start
```

**Bluetooth funktioniert nicht in Expo Go**, dafür braucht es einen Development-Build:

```bash
npx expo run:android          # oder: npx expo run:ios (nur auf einem Mac)
# oder in der Cloud: npx eas-cli@latest build --profile development
```

## Aufbau

| Datei | Aufgabe |
| --- | --- |
| `src/core/safety.ts` | Erlaubnisliste. Alles, was nicht ausdrücklich zum Lesen gehört, wird blockiert. |
| `src/core/elm327.ts` | ELM327-Client. Er ist der einzige Besitzer des Transports, jeder Befehl geht durch das Gate. |
| `src/core/catalog.ts` | 21 Standard-Sensoren (SAE J1979) mit Formeln und plausiblen Bereichen, plus Loader für eigene Herstellerwerte (JSON, geprüft). |
| `src/core/toyota.ts` | GR-Yaris-Werte aus Community-Quellen (2m/gry, gr-zoo), alle `verified: false`, plus drei Rohwert-Sonden ohne Formel. Opt-in über den Schalter auf dem Startbildschirm. |
| `src/core/scheduler.ts` | Verteilt die ca. 10-20 Abfragen pro Sekunde auf die gewählten Sensoren; Profile Alltag/Rennstrecke/Diagnose; `sanitizeProfile` prüft Sensorlisten von außen (z. B. von der KI). |
| `src/core/session.ts` | Verbindung, Erkennung der unterstützten Sensoren, Abfrageschleife, berechneter Ladedruck. |
| `src/core/recorder.ts` | Aufzeichnung und CSV-Export (lang und breit). |
| `src/core/summary.ts` | Verdichtet ein Zeitfenster zu Min/Max/Mittel/Trend. Das bekommt später die KI statt der Rohdaten. |
| `src/core/events.ts` | Ereignis-Aufnahme: Ringpuffer plus Regel (Ladedruck- oder Luftmassen-Einbruch bei offenem Gas), speichert 10 s davor und 5 s danach; manueller Marker. |
| `src/core/pulls.ts` | Findet Volllast-Züge in einer Aufzeichnung, liefert Kennzahlen und vergleicht zwei Züge. |
| `src/core/import.ts` | Liest Car-Scanner-CSV (Semikolon, Dezimalkomma) und das eigene CSV. |
| `src/core/report.ts` | Bericht für die Werkstatt als Markdown: Bedingungen, Ereignisse, Züge, ohne Ursachenbehauptung. |
| `src/core/race.ts`, `src/ui/RaceMode.tsx` | Race-Modus: Vollbild mit Schaltlicht, Drehzahl, Ladedruck samt Spitzenwert, Tempo, Gas und Temperaturen. Display bleibt an, Tippen öffnet Schaltpunkt, Markieren und Beenden. Wechselt auf das Profil „Race“ und danach zurück. |
| `src/core/diagnose.ts`, `src/ui/Diagnose.tsx` | Diagnose-Tab, nur lesend: gespeicherte, ausstehende und permanente Fehlercodes (Modi 03, 07, 0A), Motorkontrollleuchte und Bereitschafts-Tests (01 PID 01), Fahrgestellnummer und Kalibrier-ID (09), Beobachtungen aus Livewerten, Ergebnis als Markdown teilen. Läuft zwischen zwei Sensor-Abfragen, damit der Adapter nie zwei Gespräche gleichzeitig führt. |
| `src/core/trip.ts`, `src/ui/TripView.tsx` | Fahrt-Auswertung: Aufgezeichnet wird automatisch ab dem Verbinden. „Aufzeichnung stoppen“ beendet nur das Loggen (Verbindung bleibt, danach „Neue Aufzeichnung“ möglich), „Fahrt beenden (trennen)“ stoppt und trennt; auch bei abgebrochener Verbindung wird ausgewertet. Danach: Dauer, Spitzenwerte, Aufwärmzeit, Volllast-Züge, Ereignisse mit Drehzahl/Gas/Kühlmittel zum Zeitpunkt, Gemeinsamkeiten mehrerer Ereignisse, Auffälligkeiten (Kraftstoffkorrektur, Spannung, Temperaturen, Lücken), Werte-Tabelle, Bericht als Markdown und Rohdaten als CSV. Nennt nie eine Ursache. |
| `src/ui/Analyse.tsx` | Analyse-Tab: CSV laden, Züge ansehen, zwei vergleichen. |
| `src/core/simulator.ts` | Simulierter Adapter mit simuliertem Auto. |
| `src/ble/bleTransport.ts` | Bluetooth-LE-Anbindung (nur am echten Adapter testbar). |
| `src/ui/theme.ts`, `kit.tsx`, `fonts.ts` | Look der Demo: Schwarz/Weiß/Rot, scharfe Kanten, schräge Segmente, roter Schrägstrich vor Panel-Titeln, Saira Condensed für Zahlen. Hell und dunkel folgen der Systemeinstellung. Die vier benutzten Schrift-Schnitte stecken in der App (auch offline). |
| `src/ble/webTransports.ts`, `bleTransport.web.ts`, `state/share.web.ts`, `ui/pickFile.web.ts` | Browser-Version: Web Serial (COM-Port) und Web Bluetooth, Download statt Teilen-Dialog, Dateiauswahl über den Browser. Die Dateien mit `.web.ts` ersetzen auf dem Web die Handy-Gegenstücke. |
| `src/ble/classicTransport.ts`, `modules/rfcomm-serial/` | Klassisches Bluetooth (RFCOMM/SPP) für Android, z. B. den weißen Carista. Kleines eigenes Expo-Modul in Kotlin, die App-Seite ist als `Transport` getestet. |
| `App.tsx`, `src/state/useDrive.ts` | Oberfläche und Zustand. |

## Stand und bekannte Lücken

- **Getestet:** Kern (Gate, Parser, Formeln, Planer, Session, CSV, Ereignisse, Züge, Import, Bericht) mit 88 automatischen Tests und Simulator; TypeScript-Prüfung und Android-JS-Bundle laufen fehlerfrei.
- **Klassisches Bluetooth:** Der Adapter muss vorher in den Android-Bluetooth-Einstellungen gekoppelt sein (PIN meist 1234 oder 0000). Das Kotlin-Modul in `modules/rfcomm-serial/` wurde in meiner Umgebung **nicht kompiliert** (kein Android-SDK), die TypeScript-Seite ist mit einem Ersatzmodul gegen den Simulator getestet. Es braucht einen Development-Build (`npx expo run:android`), Expo Go reicht nicht. Verbindet der erste Weg nicht, probiert das Modul nacheinander sicheren, unsicheren und den versteckten Kanal-1-Zugang. Nach dem ersten Build `npx expo install --check` laufen lassen.
- **Web-Version:** Mit einem nachgebauten COM-Port im Browser durchgespielt (Verbindung, Init, Livewerte, nur Lese-Befehle), nicht mit echtem Adapter. Ob Chrome den gekoppelten Carista in der Port-Liste zeigt, hängt vom Windows-Treiber ab. Auf Android-Chrome ist Web Serial für Bluetooth nicht verlässlich, dort die APK nehmen. Nur ein Programm darf den COM-Port gleichzeitig öffnen.
- **Android-Build:** Die EAS-Konfiguration (`eas.json`) ist nicht ausgeführt, hier gab es keinen Zugang zu den Expo-Servern.
- **Fahrt-Aufzeichnung:** Die Daten liegen im Arbeitsspeicher, bis du „Fahrt beenden und auswerten“ tippst. Beendet das System die App mitten in der Fahrt, ist die Fahrt weg (kein Zwischenspeichern auf die Platte). Die Dichte der Daten hängt vom gewählten Profil ab. Die Schwellen der Auffälligkeiten sind Startwerte der App.
- **Nicht getestet:** Bluetooth mit echtem Adapter und die Oberfläche auf einem Gerät. Die BLE-UUIDs sind Standardannahmen
  (`FFF0/FFF1/FFF2` u. a.) und müssen mit deinem Adapter geprüft werden.
- **Offen:** Ob der Carista-Adapter mit fremden Apps spricht, ist nicht dokumentiert. Fällt der Test negativ aus, ist ein OBDLink CX die einfachste Alternative.
- **Toyota-spezifische Werte** (`src/core/toyota.ts`): Nur Einträge, für die eine Community-Quelle Anfrage, Steuergerät-Adresse
  und Formel nennt (Gaspedal, B+, Motoröldruck, Getriebeöl-/Kupplungstemperatur, Bremszylinder-Temperatur, Lenkwinkel,
  Aussetzer Zylinder 1). Nichts davon ist an einem Auto bestätigt. Die Quellen sind teils widersprüchlich (Einheit des Öldrucks,
  Bedeutung der Getriebeöl-Temperatur). Für Kraftstoffdruck und Saugrohrdruck gibt es nur Adresse und Steuergerät, keine Formel;
  dafür gibt es **Rohwert-Sonden** (`gr_raw_*`), die die ersten zwei Datenbytes als Zahl loggen. Es wird keine Einheit behauptet.
  Fehlt in der Antwort ein Byte, wird der Wert 30 s pausiert, statt die Verbindung zu stören.
  Nicht enthalten: Reifendruck (braucht zusätzliche AT-Befehle, die das Gate nicht erlaubt), Feststellbremse (Bit-Angabe unklar),
  Soll-Ladedruck, Klopfen, Fuel Cut (keine Definition veröffentlicht).
  Eigene Einträge kommen weiter über `loadCustomSensors`.
- **Race-Modus:** Schaltpunkt (6.500), Rotlicht/Blinken (7.000) sowie die Warnschwellen für Kühlmittel (105/112 °C) und Öl (130/145 °C) sind Startwerte von mir, nicht von Toyota. Den Schaltpunkt kannst du im Modus ändern, die übrigen Werte stehen in `src/core/race.ts`. Der Öltemperatur-Wert erscheint nur, wenn das Auto die Standard-PID 5C beantwortet. Nur auf dem Simulator und im Demo-Artefakt gesehen, nicht auf einem Gerät.
- **Diagnose:** Beschreibungen gibt es nur für rund 40 allgemeine SAE-Codes; Herstellercodes werden ohne Text angezeigt, die App rät nicht. Ob der GR Yaris die permanenten Fehler (0A) und die Kalibrier-ID beantwortet, ist offen; dann steht „vom Fahrzeug nicht beantwortet“. Keine Antwort auf Modus 03/07 liest die App als „keine“. Die Schwellen der Beobachtungen (Kraftstoffkorrektur ±10 %, Spannung 13 bis 15 V, Motor warm ab 70 °C) sind Startwerte. Löschen von Fehlern gibt es nicht, das Gate sperrt es. Nur am Simulator getestet.
- **Schwellen der Ereignis-Regel** (25 kPa Druckabfall in 1 s bei mindestens 60 % Drosselklappe und 3.000 U/min) sind begründete Startwerte, keine gemessenen. Mit echten Aufzeichnungen nachjustieren.
- **Import:** Die Zuordnung der Car-Scanner-Namen zu den App-Sensoren kennt nur wenige deutsche und englische Bezeichnungen (z. B. „Motordrehzahl“). Alles andere bleibt unter einer aus dem Namen abgeleiteten Kennung erhalten.
- **Phase 2/3 (KI):** Schnittstellen sind vorbereitet (`summarizeWindow`, `sanitizeProfile`), die KI-Anbindung selbst fehlt noch.

## Entdecker (Toyota-Werte finden)

Tab „Entdecker": sucht Steuergeräte, fragt Kennungen (Dienst 22) der Reihe nach ab, schreibt die antwortenden Rohwerte während der Fahrt mit
und vergleicht sie mit Drehzahl, Gas und anderen bekannten Werten (`src/core/discover.ts`, `src/core/correlate.ts`). Nur Leseanfragen. Die
Vorschläge sind Hinweise und müssen von Hand geprüft werden. Noch nicht an einem echten Auto getestet.
