import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Linking,
  Pressable,
  StatusBar as NativeStatusBar,
  StyleSheet,
  ScrollView,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type TextStyle,
} from 'react-native';

import { DERIVED_SENSORS } from './src/core/catalog';
import { DEFAULT_LIMITS } from './src/core/race';
import { BUILTIN_PROFILES } from './src/core/scheduler';
import { getBleManager, requestBlePermissions, scanForAdapters, type FoundAdapter } from './src/ble/bleTransport';
import { chooseBleDevice, chooseSerialPort, webBluetoothSupported, webSerialSupported } from './src/ble/webTransports';
import { TILE_META, useDrive, type LiveValue } from './src/state/useDrive';
import { BUILD, checkForUpdate, type UpdateInfo } from './src/state/updates';
import { classicSupported, listPairedAdapters, requestClassicPermissions, type PairedDevice } from './src/ble/classicTransport';
import { Analyse } from './src/ui/Analyse';
import { Entdecker } from './src/ui/Entdecker';
import { Diagnose } from './src/ui/Diagnose';
import { useAppFonts } from './src/ui/fonts';
import { Btn, Chip, ConnTag, Label, Mark, Panel, Segments, Spark, Tag, useKit } from './src/ui/kit';
import { RaceMode } from './src/ui/RaceMode';
import { TripView } from './src/ui/TripView';
import { F, clock, fmt, type Palette } from './src/ui/theme';

const DERIVED_IDS = new Set(DERIVED_SENSORS.map((d) => d.id));
const MAX_WIDTH = 1180;

type Drive = ReturnType<typeof useDrive>;

export default function App() {
  const fontsReady = useAppFonts();
  const { c, dark } = useKit();
  const drive = useDrive();
  const [tab, setTab] = useState<'live' | 'diagnose' | 'analyse' | 'entdecker'>('live');
  const live = drive.status.state === 'running';
  const busy = drive.status.state === 'connecting';
  const [race, setRace] = useState(false);
  const before = useRef<string | null>(null);

  const enterRace = () => {
    before.current = drive.profileId;
    drive.selectProfile('race');
    setRace(true);
  };
  const exitRace = () => {
    if (before.current) drive.selectProfile(before.current);
    before.current = null;
    setRace(false);
  };
  useEffect(() => {
    if (!live) setRace(false);
  }, [live]);

  if (!fontsReady) return <View style={{ flex: 1, backgroundColor: c.bg }} />;

  if (race && live) {
    return (
      <View style={{ flex: 1, backgroundColor: c.bg }}>
        <RaceMode values={drive.values} recording={drive.recording} rate={drive.queryRate} onMark={drive.markNow} onExit={exitRace} />
      </View>
    );
  }

  const st = styles(c);
  const top = Platform.OS === 'android' ? NativeStatusBar.currentHeight ?? 0 : 0;

  return (
    <View style={[st.root, { paddingTop: top }]}>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <ScrollView contentContainerStyle={st.scroll} keyboardShouldPersistTaps="handled">
        <View style={st.wrap}>
          <View style={st.header}>
            <View style={st.brand}>
              <Mark />
              <Text style={st.title} accessibilityRole="header">
                GR YARIS <Text style={{ color: c.redText }}>SCOPE</Text>
              </Text>
            </View>
            <View style={st.tags}>
              <Tag tone="ok">Nur lesen</Tag>
              {live && <ConnTag on label="verbunden" />}
              {live && drive.startedAt !== null && <RecTag startedAt={drive.startedAt} count={drive.recorded} />}
            </View>
          </View>

          <View style={st.tabs}>
            {(['live', 'diagnose', 'entdecker', 'analyse'] as const).map((t) => (
              <Pressable
                key={t}
                accessibilityRole="tab"
                accessibilityState={{ selected: tab === t }}
                onPress={() => setTab(t)}
                style={[st.tab, tab === t && { borderBottomColor: c.red }]}
              >
                <Text style={[st.tabText, tab === t && { color: c.fg }]}>{t === 'live' ? 'Live' : t === 'diagnose' ? 'Diagnose' : t === 'entdecker' ? 'Entdecker' : 'Analyse'}</Text>
              </Pressable>
            ))}
          </View>

          {tab === 'analyse' ? (
            <Analyse />
          ) : tab === 'diagnose' ? (
            <Diagnose drive={drive} connected={live} />
          ) : tab === 'entdecker' ? (
            <Entdecker drive={drive} connected={live} />
          ) : drive.trip ? (
            <TripView drive={drive} trip={drive.trip} />
          ) : live ? (
            <Dashboard drive={drive} onRace={enterRace} />
          ) : (
            <Start drive={drive} busy={busy} />
          )}
        </View>
      </ScrollView>
    </View>
  );
}

/** Shows that the drive is being logged: elapsed time and number of values. */
function RecTag({ startedAt, count }: { startedAt: number; count: number }) {
  const { c } = useKit();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, borderColor: c.red, borderWidth: 1, borderRadius: 2, paddingHorizontal: 10, paddingVertical: 4 }}>
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.red }} />
      <Text style={{ color: c.redText, fontFamily: F.bodyBold, fontSize: 11, letterSpacing: 1.3, textTransform: 'uppercase' }}>
        Aufzeichnung {mm}:{ss} · {count} Werte
      </Text>
    </View>
  );
}

// ---------------------------------------------------------------------------

function Start({ drive, busy }: { drive: Drive; busy: boolean }) {
  const { c } = useKit();
  const st = styles(c);
  const [found, setFound] = useState<FoundAdapter[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [paired, setPaired] = useState<PairedDevice[] | null>(null);
  const [loadingPaired, setLoadingPaired] = useState(false);
  const [baud, setBaud] = useState(38400);
  const isWeb = Platform.OS === 'web';
  const [update, setUpdate] = useState<UpdateInfo | null>(null);

  // Ask once per visit of this screen whether a newer build exists (Android app only, never while driving).
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    let alive = true;
    void checkForUpdate().then((u) => alive && setUpdate(u));
    return () => {
      alive = false;
    };
  }, []);

  const scan = async () => {
    setScanError(null);
    setFound([]);
    if (!(await requestBlePermissions())) {
      setScanError('Bluetooth-Berechtigung fehlt.');
      return;
    }
    setScanning(true);
    try {
      await scanForAdapters(getBleManager(), setFound);
    } catch (e) {
      setScanError(
        e instanceof Error
          ? `${e.message} (Bluetooth braucht einen Development-Build, Expo Go reicht nicht.)`
          : String(e),
      );
    } finally {
      setScanning(false);
    }
  };

  const loadPaired = async () => {
    setScanError(null);
    setLoadingPaired(true);
    try {
      if (!(await requestClassicPermissions())) throw new Error('Bluetooth-Berechtigung fehlt.');
      setPaired(await listPairedAdapters());
    } catch (e) {
      setPaired(null);
      setScanError(
        e instanceof Error
          ? `${e.message} (Klassisches Bluetooth braucht einen Development-Build mit dem Modul der App, Expo Go reicht nicht.)`
          : String(e),
      );
    } finally {
      setLoadingPaired(false);
    }
  };

  /** Browser: the browser itself shows the device chooser, and it must open from a click. */
  const pickWeb = async (kind: 'serial' | 'ble') => {
    setScanError(null);
    try {
      if (kind === 'serial') {
        const port = await chooseSerialPort();
        drive.connect({ kind: 'serial', port, baudRate: baud, name: 'COM-Port' });
      } else {
        const device = await chooseBleDevice();
        drive.connect({ kind: 'webble', device, name: device.name ?? 'BLE-Adapter' });
      }
    } catch (e) {
      // Closing the chooser without a choice is not an error.
      if (e instanceof Error && e.name === 'NotFoundError') return;
      setScanError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <View style={st.stack}>
      {update && (
        <Panel title="Neue Version">
          <Text style={st.hint}>
            Build {update.build} ist verfügbar (installiert: {Number.isFinite(BUILD) ? BUILD : 'Entwicklung'}). Nach dem Tippen lädt der Browser die
            Datei. Öffne sie, Android fragt einmal nach der Erlaubnis und installiert sie über die bestehende App. Einstellungen bleiben erhalten.
          </Text>
          <Btn variant="red" label="Herunterladen und installieren" onPress={() => void Linking.openURL(update.apkUrl)} />
        </Panel>
      )}
      <Panel title="Verbindung">
        <Text style={st.hint}>
          Liest Live-Daten aus dem Fahrzeug. Die App sendet ausschließlich Lese-Anfragen: kein Codieren, kein Löschen von
          Fehlern, keine Steuergeräte-Eingriffe.
        </Text>

        {drive.status.state === 'error' && <Text style={st.error}>{drive.status.message}</Text>}


        {!isWeb && <Btn label={scanning ? 'Suche läuft ...' : 'OBD-Adapter per Bluetooth suchen'} disabled={busy || scanning} onPress={scan} />}

        {isWeb && (
          <>
            <Btn variant="red" label="Adapter per COM-Port verbinden (gekoppelter Carista, USB)" disabled={busy || !webSerialSupported()} onPress={() => pickWeb('serial')} />
            <Text style={st.hint}>
              Windows: den Adapter zuerst in den Windows-Bluetooth-Einstellungen koppeln (PIN meist 1234 oder 0000), Zündung an.
              Er erscheint dann in der Liste des Browsers. Bei USB-Adaptern passt meist 38400 Baud.
            </Text>
            <View style={st.chips}>
              {[38400, 115200, 9600].map((b) => (
                <Chip key={b} label={String(b)} on={baud === b} onPress={() => setBaud(b)} />
              ))}
            </View>
            <Btn label="Bluetooth-LE-Adapter wählen" disabled={busy || !webBluetoothSupported()} onPress={() => pickWeb('ble')} />
            {!webSerialSupported() && <Text style={st.error}>Dieser Browser unterstützt keine Adapter-Anbindung. Bitte Chrome oder Edge verwenden.</Text>}
          </>
        )}

        {classicSupported && (
          <>
            <Btn variant="red" label={loadingPaired ? 'Lade ...' : 'Gekoppelte Adapter zeigen (klassisches Bluetooth)'} disabled={busy || loadingPaired} onPress={loadPaired} />
            <Text style={st.hint}>
              Für Adapter wie den weißen Carista: erst in den Android-Bluetooth-Einstellungen koppeln (PIN meist 1234 oder 0000), Zündung an,
              dann hier antippen.
            </Text>
            {paired?.length === 0 && <Text style={st.hint}>Kein gekoppeltes Gerät gefunden.</Text>}
            {paired?.map((d) => (
              <Pressable key={d.address} style={st.device} disabled={busy} onPress={() => drive.connect({ kind: 'classic', address: d.address, name: d.name })}>
                <Text style={st.deviceName}>{d.name}</Text>
                <Text style={st.hint}>{d.address}</Text>
              </Pressable>
            ))}
          </>
        )}

        {busy && (
          <View style={st.row}>
            <ActivityIndicator color={c.red} />
            <Text style={st.hint}>Verbinde und prüfe unterstützte Sensoren ...</Text>
          </View>
        )}
        {scanError && <Text style={st.error}>{scanError}</Text>}

        {found.map((item) => (
          <Pressable key={item.id} style={st.device} onPress={() => drive.connect({ kind: 'ble', deviceId: item.id, name: item.name })}>
            <Text style={st.deviceName}>{item.name}</Text>
            <Text style={st.hint}>{item.rssi !== null ? `${item.rssi} dBm` : ''}</Text>
          </Pressable>
        ))}
      </Panel>

      <Panel title="Toyota-Werte">
        <View style={st.row}>
          <View style={{ flex: 1 }}>
            <Text style={st.toggleTitle}>GR-Yaris-Werte zusätzlich lesen (ungeprüft)</Text>
            <Text style={st.hint}>
              Gaspedal, Öldruck, Kupplungstemperatur und Rohwerte zum Kraftstoffdruck aus Community-Quellen. Nicht am Auto bestätigt. Es
              werden nur Leseanfragen gesendet.
            </Text>
          </View>
          <Switch value={drive.toyota} onValueChange={drive.setToyota} disabled={busy} trackColor={{ true: c.red, false: c.line }} thumbColor="#fff" />
        </View>
      </Panel>
      <Text style={st.hint}>Version 0.1.0{Number.isFinite(BUILD) ? ` · Build ${BUILD}` : ' · Entwicklung'}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------

function Dashboard({ drive, onRace }: { drive: Drive; onRace: () => void }) {
  const { c } = useKit();
  const st = styles(c);
  const { width } = useWindowDimensions();
  const wide = width >= 760;
  const contentW = Math.min(width - 32, MAX_WIDTH);

  const ids = [...drive.activeIds];
  if (ids.includes('map')) ids.push('boost');

  const cols = Math.max(2, Math.floor((contentW + 12) / (150 + 12)));
  const tileW = (contentW - 12 * (cols - 1)) / cols;

  const rpm = drive.values.rpm?.value;
  const boost = drive.values.boost?.value;
  const speed = drive.values.speed?.value;
  const segCount = 35;
  const lit = rpm === undefined ? 0 : Math.min(segCount, Math.floor(rpm / 200));

  return (
    <View style={st.stack}>
      {/* Instrument */}
      <View style={[st.cluster, wide && { flexDirection: 'row', flexWrap: 'wrap' }]}>
        <View style={[{ gap: 2 }, wide && { flex: 1.5 }]}>
          <Label>Drehzahl</Label>
          <View style={st.bigRow}>
            <Text style={[st.bigNum, { fontSize: wide ? 120 : 80 }]} numberOfLines={1}>
              {rpm === undefined ? '–' : fmt(Math.round(rpm / 10) * 10)}
            </Text>
            <Text style={st.unit}>U/min</Text>
          </View>
        </View>
        <View style={[st.reads, wide && { flex: 1, flexDirection: 'column', alignItems: 'stretch' }]}>
          <View style={{ flex: 1 }}>
            <Label>Ladedruck</Label>
            <View style={st.bigRow}>
              <Text style={[st.bigNum, { fontSize: 52 }]} numberOfLines={1}>
                {boost === undefined ? '–' : fmt(boost, 2)}
              </Text>
              <Text style={st.unit}>bar</Text>
            </View>
          </View>
          <View style={{ flex: 1 }}>
            <Label>Tempo</Label>
            <View style={st.bigRow}>
              <Text style={[st.bigNum, { fontSize: 52 }]} numberOfLines={1}>
                {speed === undefined ? '–' : fmt(speed)}
              </Text>
              <Text style={st.unit}>km/h</Text>
            </View>
          </View>
        </View>
        <View style={{ gap: 6, width: '100%' }}>
          <Segments count={segCount} lit={lit} colorOf={(i) => (i * 200 >= DEFAULT_LIMITS.shiftRpm - 400 ? c.red : c.fg)} />
          <View style={st.scale}>
            {[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
              <Text key={n} style={st.scaleText}>
                {n}
              </Text>
            ))}
          </View>
        </View>
      </View>

      <Panel title="Sensor-Profil">
        <Text style={st.hint}>
          Alle gelesenen Werte werden aufgezeichnet, bis du die Aufzeichnung stoppst oder die Fahrt beendest, und danach ausgewertet. „Aufzeichnung stoppen“ lässt die Verbindung offen. Wie dicht, bestimmt das Profil: „Alles“ liest alle Werte, die das Auto liefert. „Schnitt-Jäger“ und „Rennstrecke“ lesen weniger Werte dafür schneller, „Alltag“ am sparsamsten.
        </Text>
        <Text style={st.hint}>
          {drive.profile.description}
          {drive.supported ? ` Fahrzeug unterstützt ${drive.supported.have} von ${drive.supported.total} bekannten Standardwerten.` : ''}
        </Text>
        {drive.queryRate !== null && (
          <Text style={st.hint}>
            Zurzeit kommen {drive.queryRate.toFixed(0)} Werte pro Sekunde an, verteilt auf {drive.activeIds.length} Messgrößen. {drive.batchSize > 1 ? `Das Auto liefert bis zu ${drive.batchSize} Werte pro Anfrage.` : 'Das Auto liefert die Werte einzeln (eine pro Anfrage).'}
          </Text>
        )}
        {drive.unsupportedNames.length > 0 && (
          <Text style={st.hint}>Vom Auto nicht geliefert, daher ausgelassen: {drive.unsupportedNames.join(', ')}.</Text>
        )}
        <View style={st.chips}>
          {BUILTIN_PROFILES.map((p) => (
            <Chip key={p.id} label={p.name} on={drive.profileId === p.id} onPress={() => drive.selectProfile(p.id)} />
          ))}
        </View>
        <View style={st.chips}>
          {drive.recording ? (
            <Btn label="Aufzeichnung stoppen" variant="red" onPress={drive.stopRecording} />
          ) : (
            <Btn label="Aufzeichnung starten" variant="red" onPress={drive.startRecording} />
          )}
          <Btn label="Fahrt beenden (trennen)" onPress={drive.disconnect} />
          <Btn label="Race-Modus (Vollbild)" onPress={onRace} />
          <Btn label="CSV bisher teilen" onPress={drive.exportCsv} />
        </View>
        {drive.exportMessage && <Text style={st.error}>{drive.exportMessage}</Text>}
      </Panel>

      <View style={st.tiles}>
        {ids.map((id) => (
          <Tile key={id} id={id} value={drive.values[id]} history={drive.history[id]} width={tileW} />
        ))}
      </View>

      <Panel title={`Ereignisse (${drive.events.length})`}>
        {drive.events.length === 0 && (
          <Text style={st.hint}>
            Die App merkt sich laufend die letzten 10 Sekunden. Bricht bei offenem Gas der Ladedruck oder die Luftmasse ein, speichert sie 10 s davor und 5 s danach.
          </Text>
        )}
        {drive.events.map((e) => (
          <View key={e.id} style={st.event}>
            <Text style={st.eventTitle}>
              {clock(e.triggerT)} · {e.label}
            </Text>
            <Text style={st.hint}>{e.detail}</Text>
            <Btn label="Ereignis als CSV teilen" onPress={() => drive.exportEvent(e)} style={{ alignSelf: 'flex-start', marginTop: 8 }} />
          </View>
        ))}
        <View style={st.chips}>
          <Btn label="Jetzt markieren" onPress={drive.markNow} />
        </View>
      </Panel>

      <Panel title="Bericht für die Werkstatt">
        <TextInput
          style={st.input}
          value={drive.notes}
          onChangeText={drive.setNotes}
          placeholder="Beschreibung für den Bericht, z. B. Schnitt bei 4.900 U/min, nur kalt"
          placeholderTextColor={c.muted}
          multiline
        />
        <Btn label="Bericht teilen" onPress={drive.exportReport} />
      </Panel>
    </View>
  );
}

function Tile({ id, value, history, width }: { id: string; value?: LiveValue; history?: number[]; width: number }) {
  const { c } = useKit();
  const st = styles(c);
  const meta = TILE_META.get(id);
  if (!meta) return null;
  const flag = Boolean(value?.outOfRange);
  const text = value ? value.value.toFixed(meta.decimals) : '–';
  return (
    <View style={[st.tile, { width }, flag && { borderColor: c.amber }]}>
      <Text style={st.tileName} numberOfLines={2}>
        {meta.name}
        {DERIVED_IDS.has(id) ? <Text style={{ color: c.redText }}> · berechnet</Text> : null}
      </Text>
      <View style={st.bigRow}>
        <Text style={[st.tileValue, flag && { color: c.amber }]}>
          {text}
        </Text>
        <Text style={st.tileUnit}>{meta.unit}</Text>
      </View>
      <Spark values={history ?? []} color={flag ? c.amber : c.fg} />
      <Text style={[st.tileMeta, { color: flag ? c.amber : 'transparent' }]}>außerhalb plausibel</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------

const cache = new WeakMap<Palette, ReturnType<typeof build>>();
function styles(c: Palette) {
  let v = cache.get(c);
  if (!v) {
    v = build(c);
    cache.set(c, v);
  }
  return v;
}

function build(c: Palette) {
  const label: TextStyle = { color: c.muted, fontFamily: F.bodyBold, fontSize: 11, letterSpacing: 1.8, textTransform: 'uppercase' };
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: c.bg },
    scroll: { paddingVertical: 20, paddingHorizontal: 16 },
    wrap: { width: '100%', maxWidth: MAX_WIDTH, alignSelf: 'center', gap: 16 },
    header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
    brand: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    title: { color: c.fg, fontFamily: F.display, fontSize: 30, letterSpacing: 1.2 },
    tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', flexShrink: 1, maxWidth: '100%' },
    tabs: { flexDirection: 'row', gap: 20, borderBottomColor: c.line, borderBottomWidth: 1 },
    tab: { paddingVertical: 8, borderBottomWidth: 2, borderBottomColor: 'transparent', marginBottom: -1 },
    tabText: { color: c.muted, fontFamily: F.display, fontSize: 18, letterSpacing: 1.6, textTransform: 'uppercase' },
    stack: { gap: 16 },
    hint: { color: c.muted, fontFamily: F.body, fontSize: 13.5, lineHeight: 19 },
    error: { color: c.amber, fontFamily: F.body, fontSize: 13.5 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
    toggleTitle: { color: c.fg, fontFamily: F.bodyBold, fontSize: 15 },
    device: { backgroundColor: c.surface2, borderColor: c.line, borderWidth: 1, borderRadius: 2, padding: 14, flexDirection: 'row', justifyContent: 'space-between' },
    deviceName: { color: c.fg, fontFamily: F.bodyBold, fontSize: 15 },
    cluster: { backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: 2, paddingTop: 18, paddingBottom: 16, paddingHorizontal: 20, gap: 16 },
    bigRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 8 },
    bigNum: { color: c.fg, fontFamily: F.display, fontVariant: ['tabular-nums'] },
    unit: { color: c.muted, fontFamily: F.bodyBold, fontSize: 14 },
    reads: { flexDirection: 'row', gap: 20, alignItems: 'flex-end' },
    scale: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 7 },
    scaleText: { ...label, letterSpacing: 0, fontFamily: F.body, textTransform: 'none' },
    tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
    tile: { backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: 2, paddingTop: 12, paddingBottom: 10, paddingHorizontal: 14, gap: 6 },
    tileName: { ...label, fontSize: 11.5, letterSpacing: 0.4, minHeight: 32 },
    tileValue: { color: c.fg, fontFamily: F.display, fontSize: 40, fontVariant: ['tabular-nums'] },
    tileUnit: { color: c.muted, fontFamily: F.bodyBold, fontSize: 13 },
    tileMeta: { fontFamily: F.bodyBold, fontSize: 11.5 },
    event: { borderColor: c.red, borderWidth: 1, borderRadius: 2, padding: 14, backgroundColor: c.surface2, gap: 2 },
    eventTitle: { color: c.fg, fontFamily: F.display, fontSize: 18, letterSpacing: 0.7 },
    input: { backgroundColor: c.surface2, borderColor: c.line, borderWidth: 1, borderRadius: 2, padding: 12, color: c.fg, fontFamily: F.body, minHeight: 72 },
  });
}
