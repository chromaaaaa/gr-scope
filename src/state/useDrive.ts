import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { DERIVED_SENSORS, STANDARD_SENSORS } from '../core/catalog';
import { assessLive, diagnosticsToMarkdown, type DiagnosticReport } from '../core/diagnose';
import { ElmClient } from '../core/elm327';
import { GR_YARIS_SENSORS } from '../core/toyota';
import { correlateRaw, correlationToMarkdown, type CorrelationResult } from '../core/correlate';
import {
  SCAN_RANGES,
  detectEcus,
  discoveryToMarkdown,
  scanDids,
  sensorForDid,
  type FoundDid,
  type FoundEcu,
} from '../core/discover';
import { EventDetector, type CutEvent } from '../core/events';
import { detectPulls } from '../core/pulls';
import { Recorder, type SensorMeta } from '../core/recorder';
import { buildReport, conditionsAtStart } from '../core/report';
import { evaluateTrip, tripToMarkdown, type TripEvaluation } from '../core/trip';
import { BUILTIN_PROFILES } from '../core/scheduler';
import { Session, type Sample, type SessionStatus } from '../core/session';
import { BleTransport, getBleManager } from '../ble/bleTransport';
import { WebBleTransport, WebSerialTransport, type BleDeviceLike, type SerialPortLike } from '../ble/webTransports';
import { saveOrShare } from './share';
import { ClassicTransport } from '../ble/classicTransport';

export type Source =
  | { kind: 'ble'; deviceId: string; name: string }
  | { kind: 'classic'; address: string; name: string }
  | { kind: 'serial'; port: SerialPortLike; baudRate: number; name: string }
  | { kind: 'webble'; device: BleDeviceLike; name: string };

export interface LiveValue {
  value: number;
  outOfRange: boolean;
  t: number;
}

export interface TileMeta {
  id: string;
  name: string;
  unit: string;
  decimals: number;
}

function sourceLabel(source: Source): string {
  switch (source.kind) {
    case 'serial':
      return 'COM-Port';
    default:
      return source.name;
  }
}

/** About 10 s of trend at the 200 ms screen update. */
const HISTORY_POINTS = 50;

const decimalsFor = (scale: number) => (scale >= 1 ? 0 : scale >= 0.1 ? 1 : 2);
/** RPM arrives in steps of 0.25; whole numbers are all anyone reads. */
const DECIMALS_OVERRIDE: Record<string, number> = { rpm: 0 };

export const TILE_META: Map<string, TileMeta> = new Map([
  ...STANDARD_SENSORS.map((s): [string, TileMeta] => [
    s.id,
    { id: s.id, name: s.name, unit: s.unit, decimals: DECIMALS_OVERRIDE[s.id] ?? decimalsFor(s.decode.scale) },
  ]),
  ...GR_YARIS_SENSORS.map((s): [string, TileMeta] => [
    s.id,
    { id: s.id, name: s.name, unit: s.unit, decimals: decimalsFor(s.decode.scale) },
  ]),
  ...DERIVED_SENSORS.map((s): [string, TileMeta] => [
    s.id,
    { id: s.id, name: s.name, unit: s.unit, decimals: s.decimals },
  ]),
]);

const RECORD_META: Map<string, SensorMeta> = new Map(
  [...TILE_META.values()].map((m) => [m.id, { id: m.id, name: m.name, unit: m.unit }]),
);

export function useDrive() {
  const sessionRef = useRef<Session | null>(null);
  const recorderRef = useRef(new Recorder());
  const recordingRef = useRef(false);
  const valuesRef = useRef<Record<string, LiveValue>>({});
  const detectorRef = useRef<EventDetector | null>(null);
  const historyRef = useRef<Map<string, number[]>>(new Map());
  const eventsRef = useRef<CutEvent[]>([]);
  const tripRef = useRef<{ startedAt: number; label: string } | null>(null);
  const wasRunningRef = useRef(false);
  const labelRef = useRef('');

  const [status, setStatus] = useState<SessionStatus>({ state: 'idle' });
  const [values, setValues] = useState<Record<string, LiveValue>>({});
  const [history, setHistory] = useState<Record<string, number[]>>({});
  const [sourceKind, setSourceKind] = useState<Source['kind'] | null>(null);
  const [profileId, setProfileId] = useState(BUILTIN_PROFILES[0].id);
  const [recording, setRecording] = useState(false);
  const [recorded, setRecorded] = useState(0);
  const [supported, setSupported] = useState<{ have: number; total: number } | null>(null);
  const [activeIds, setActiveIds] = useState<string[]>([]);
  const [unsupportedNames, setUnsupportedNames] = useState<string[]>([]);
  const [queryRate, setQueryRate] = useState<number | null>(null);
  const [batchSize, setBatchSize] = useState(1);
  const namesRef = useRef<Map<string, string>>(new Map());
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [events, setEvents] = useState<CutEvent[]>([]);
  const [notes, setNotes] = useState('');
  const [toyota, setToyota] = useState(false);
  const [trip, setTrip] = useState<TripEvaluation | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const tickRef = useRef(0);
  const [diag, setDiag] = useState<DiagnosticReport | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagError, setDiagError] = useState<string | null>(null);

  // Discovery of manufacturer values ("Entdecker")
  const [ecus, setEcus] = useState<FoundEcu[] | null>(null);
  const [foundDids, setFoundDids] = useState<FoundDid[]>([]);
  const [scan, setScan] = useState<{ job: 'ecus' | 'dids' | null; done: number; total: number; message: string | null }>({
    job: null,
    done: 0,
    total: 0,
    message: null,
  });
  const stopScanRef = useRef(false);
  const rawLengthsRef = useRef<Map<string, number>>(new Map());
  const [watching, setWatching] = useState(0);
  const [correlation, setCorrelation] = useState<CorrelationResult | null>(null);

  // Push values to React at ~5 fps; the adapter can deliver faster than the screen needs.
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      const h = historyRef.current;
      for (const [id, v] of Object.entries(valuesRef.current)) {
        if (now - v.t > 3000) continue; // stale value: do not draw a flat line
        const arr = h.get(id) ?? [];
        arr.push(v.value);
        if (arr.length > HISTORY_POINTS) arr.shift();
        h.set(id, arr);
      }
      setValues({ ...valuesRef.current });
      setHistory(Object.fromEntries([...h].map(([id, arr]) => [id, [...arr]])));
      if (recordingRef.current) setRecorded(recorderRef.current.count);
      tickRef.current += 1;
      if (tickRef.current % 10 === 0 && sessionRef.current) {
        const r = Object.values(sessionRef.current.achievedRates()).reduce((a, b) => a + b, 0);
        setQueryRate(Number.isFinite(r) ? r : null);
        setBatchSize(sessionRef.current.batchSize);
      }
    }, 200);
    return () => clearInterval(timer);
  }, []);

  const profile = useMemo(
    () => BUILTIN_PROFILES.find((p) => p.id === profileId) ?? BUILTIN_PROFILES[0],
    [profileId],
  );

  const makeDetector = useCallback(
    () =>
      new EventDetector((e) => {
        eventsRef.current.push(e);
        setEvents((prev) => [e, ...prev]);
      }),
    [],
  );

  /** Clears the log and starts a new recording (events included). */
  const beginRecording = useCallback(
    (label: string) => {
      recorderRef.current.clear();
      setRecorded(0);
      eventsRef.current = [];
      setEvents([]);
      detectorRef.current = makeDetector();
      recordingRef.current = true;
      setRecording(true);
      tripRef.current = { startedAt: Date.now(), label };
      setStartedAt(tripRef.current.startedAt);
    },
    [makeDetector],
  );

  /** Stops logging and evaluates what was recorded. The connection is not touched. */
  const closeRecording = useCallback((endedBy: 'user' | 'lost') => {
    recordingRef.current = false;
    setRecording(false);
    detectorRef.current?.flush();
    const info = tripRef.current;
    tripRef.current = null;
    setStartedAt(null);
    if (!info) return;
    setTrip(
      evaluateTrip({
        samples: recorderRef.current.all,
        events: [...eventsRef.current].sort((x, y) => x.triggerT - y.triggerT),
        meta: RECORD_META,
        startedAt: info.startedAt,
        endedAt: Date.now(),
        endedBy,
        sourceLabel: info.label,
      }),
    );
  }, []);

  /** Remember which of the wanted sensors the car really delivers, so the screen only shows those. */
  const applyProfileResult = useCallback((session: Session, wanted: Array<{ sensorId: string }>) => {
    const active = session.activeSensorIds;
    const kept = new Set(active);
    const first = wanted.map((e) => e.sensorId).filter((id) => kept.has(id));
    const listed = new Set(first);
    setActiveIds([...first, ...active.filter((id) => !listed.has(id))]);
    setUnsupportedNames(wanted.filter((e) => !kept.has(e.sensorId)).map((e) => namesRef.current.get(e.sensorId) ?? e.sensorId));
  }, []);

  const connect = useCallback(async (source: Source) => {
    if (sessionRef.current) return;
    valuesRef.current = {};
    historyRef.current.clear();
    setValues({});
    setHistory({});
    setSourceKind(source.kind);
    setEvents([]);
    eventsRef.current = [];
    setDiag(null);
    setDiagError(null);
    setEcus(null);
    setFoundDids([]);
    setScan({ job: null, done: 0, total: 0, message: null });
    rawLengthsRef.current = new Map();
    setWatching(0);
    setCorrelation(null);
    setTrip(null);

    let transport;
    try {
      transport =
        source.kind === 'ble'
          ? new BleTransport(getBleManager(), source.deviceId)
          : source.kind === 'classic'
            ? new ClassicTransport(source.address)
            : source.kind === 'serial'
              ? new WebSerialTransport(source.port, source.baudRate)
              : new WebBleTransport(source.device);
    } catch (e) {
      // e.g. the native Bluetooth module is missing (Expo Go, or a build made before it was added)
      setStatus({ state: 'error', message: e instanceof Error ? e.message : String(e) });
      return;
    }
    const catalog = toyota ? [...STANDARD_SENSORS, ...GR_YARIS_SENSORS] : STANDARD_SENSORS;
    const session = new Session(new ElmClient(transport), catalog);
    sessionRef.current = session;
    namesRef.current = new Map(catalog.map((x) => [x.id, x.name]));
    setActiveIds([]);
    setUnsupportedNames([]);
    setQueryRate(null);
    // Everything is logged from here until the recording is stopped.
    wasRunningRef.current = false;
    labelRef.current = sourceLabel(source);
    beginRecording(labelRef.current);
    session.onStatus(setStatus);
    session.onSample((s: Sample) => {
      valuesRef.current[s.sensorId] = { value: s.value, outOfRange: s.outOfRange, t: s.t };
      if (recordingRef.current) {
        recorderRef.current.add(s);
        detectorRef.current?.feed(s);
      }
    });
    try {
      await session.start(profile.entries, profile.everything, profile.paced);
      setSupported({ have: session.supportedIds.size, total: catalog.length });
      applyProfileResult(session, profile.entries);
    } catch {
      sessionRef.current = null; // status already carries the error message
      recordingRef.current = false;
      setRecording(false);
      tripRef.current = null;
      setStartedAt(null);
    }
  }, [profile, toyota, beginRecording, applyProfileResult]);

  /** Ends the drive: stops logging, evaluates, and closes the connection. */
  const finish = useCallback(
    async (endedBy: 'user' | 'lost') => {
      const session = sessionRef.current;
      sessionRef.current = null;
      if (session) await session.stop().catch(() => undefined);
      closeRecording(endedBy);
      wasRunningRef.current = false;
      setStatus({ state: 'idle' });
      setSourceKind(null);
    },
    [closeRecording],
  );

  /** Stop logging by hand. The connection stays open and the live values keep running. */
  const stopRecording = useCallback(() => {
    if (recordingRef.current) closeRecording('user');
  }, [closeRecording]);

  /** Start a fresh recording while connected. */
  const startRecording = useCallback(() => {
    if (!sessionRef.current || recordingRef.current) return;
    setTrip(null);
    setExportMessage(null);
    beginRecording(labelRef.current);
  }, [beginRecording]);

  const disconnect = useCallback(() => finish('user'), [finish]);

  // The adapter went away during a drive: still evaluate everything up to that point.
  useEffect(() => {
    if (status.state === 'running') wasRunningRef.current = true;
    else if ((status.state === 'error' || status.state === 'stopped') && wasRunningRef.current && sessionRef.current) {
      void finish('lost');
    }
  }, [status, finish]);

  const selectProfile = useCallback((id: string) => {
    setProfileId(id);
    const p = BUILTIN_PROFILES.find((x) => x.id === id);
    const session = sessionRef.current;
    if (p && session) {
      session.setProfile(p.entries, p.everything, p.paced);
      applyProfileResult(session, p.entries);
    }
  }, [applyProfileResult]);

  const shareText = useCallback(async (name: string, content: string, mimeType: string, title: string) => {
    try {
      setExportMessage(await saveOrShare(name, content, mimeType, title));
    } catch (e) {
      setExportMessage(`Export fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, []);

  const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

  const exportCsv = useCallback(async () => {
    const recorder = recorderRef.current;
    if (recorder.count === 0) {
      setExportMessage('Noch nichts aufgezeichnet.');
      return;
    }
    await shareText(`yaris-fahrt-${stamp()}.csv`, recorder.toLongCsv(RECORD_META), 'text/csv', 'Fahrt exportieren');
  }, [shareText]);

  /** One captured event (seconds before and after) as its own CSV. */
  const exportEvent = useCallback(
    async (event: CutEvent) => {
      const r = new Recorder();
      event.samples.forEach((x) => r.add(x));
      await shareText(`yaris-ereignis-${stamp()}.csv`, r.toLongCsv(RECORD_META), 'text/csv', 'Ereignis exportieren');
    },
    [shareText],
  );

  /** Marks "just now" by hand; the app keeps the seconds around it like an automatic event. */
  const markNow = useCallback(() => detectorRef.current?.mark(Date.now()), []);

  const exportReport = useCallback(async () => {
    const samples = recorderRef.current.all;
    const fuel = valuesRef.current.fuel_level?.value;
    const text = buildReport({
      createdAt: new Date(),
      notes: {
        vehicle: 'Toyota GR Yaris',
        symptom: notes.trim() || undefined,
        tankPercent: fuel,
      },
      conditions: conditionsAtStart(samples),
      events,
      pulls: detectPulls(samples),
    });
    await shareText(`yaris-bericht-${stamp()}.md`, text, 'text/markdown', 'Bericht teilen');
  }, [events, notes, shareText]);

  const exportTripReport = useCallback(async () => {
    if (!trip) return;
    await shareText(
      `yaris-auswertung-${stamp()}.md`,
      tripToMarkdown(trip, { notes, vehicle: 'Toyota GR Yaris' }),
      'text/markdown',
      'Auswertung teilen',
    );
  }, [trip, notes, shareText]);

  const dismissTrip = useCallback(() => {
    setTrip(null);
    setExportMessage(null);
  }, []);

  const runDiagnostics = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || diagBusy) return;
    setDiagBusy(true);
    setDiagError(null);
    try {
      setDiag(await session.readDiagnostics());
    } catch (e) {
      setDiagError(e instanceof Error ? e.message : String(e));
    } finally {
      setDiagBusy(false);
    }
  }, [diagBusy]);

  // --- Entdecker -------------------------------------------------------------------------------

  const findEcus = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || scan.job) return;
    stopScanRef.current = false;
    setEcus([]);
    setScan({ job: 'ecus', done: 0, total: 0, message: null });
    try {
      const found = await session.runExclusive((elm) => detectEcus(elm, { isStopped: () => stopScanRef.current, onEcu: (e) => setEcus((l) => [...(l ?? []), e]) }));
      setEcus(found);
      setScan({ job: null, done: 0, total: 0, message: found.length === 0 ? 'Kein Steuergerät hat geantwortet.' : null });
    } catch (e) {
      setScan({ job: null, done: 0, total: 0, message: e instanceof Error ? e.message : String(e) });
    }
  }, [scan.job]);

  const startScan = useCallback(
    async (header: string, rangeId: string) => {
      const session = sessionRef.current;
      const range = SCAN_RANGES.find((r) => r.id === rangeId);
      if (!session || !range || scan.job) return;
      stopScanRef.current = false;
      setScan({ job: 'dids', done: 0, total: 0, message: null });
      const merge = (list: FoundDid[]) =>
        setFoundDids((old) => [...old.filter((o) => o.header !== header), ...list].sort((a, b) => (a.header + a.did).localeCompare(b.header + b.did)));
      try {
        const res = await session.runExclusive((elm) =>
          scanDids(elm, {
            header,
            range,
            isStopped: () => stopScanRef.current,
            onProgress: (done, total, found) => {
              setScan({ job: 'dids', done, total, message: null });
              merge([...found]);
            },
          }),
        );
        merge(res.found);
        setScan({
          job: null,
          done: res.scanned,
          total: res.total,
          message: res.reason ?? (res.stopped ? `Abgebrochen nach ${res.scanned} von ${res.total}.` : null),
        });
      } catch (e) {
        setScan({ job: null, done: 0, total: 0, message: e instanceof Error ? e.message : String(e) });
      }
    },
    [scan.job],
  );

  const stopScan = useCallback(() => {
    stopScanRef.current = true;
  }, []);

  /** Reads the discovered raw values alongside the known ones, so they can be compared afterwards. */
  const watchFound = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    const sensors = foundDids.map(sensorForDid).filter((x): x is NonNullable<typeof x> => x !== null).slice(0, 24);
    if (sensors.length === 0) return;
    for (const x of sensors) {
      rawLengthsRef.current.set(x.id, x.decode.length);
      TILE_META.set(x.id, { id: x.id, name: x.name, unit: '', decimals: 0 });
      RECORD_META.set(x.id, { id: x.id, name: x.name, unit: '' });
      namesRef.current.set(x.id, x.name);
    }
    session.registerSensors(sensors);
    const known = [
      { sensorId: 'rpm', hz: 8 },
      { sensorId: 'throttle', hz: 6 },
      { sensorId: 'map', hz: 6 },
      { sensorId: 'speed', hz: 3 },
      { sensorId: 'load', hz: 3 },
      { sensorId: 'maf', hz: 3 },
      { sensorId: 'timing', hz: 2 },
      { sensorId: 'coolant', hz: 0.5 },
      { sensorId: 'iat', hz: 0.5 },
    ];
    const entries = [...known, ...sensors.map((x) => ({ sensorId: x.id, hz: 2 }))];
    session.setProfile(entries, false, false);
    applyProfileResult(session, entries);
    setWatching(sensors.length);
    setCorrelation(null);
    if (!recordingRef.current) startRecording();
  }, [foundDids, applyProfileResult, startRecording]);

  const analyse = useCallback(() => {
    const refs = [...STANDARD_SENSORS.map((s) => s.id), 'boost'];
    setCorrelation(correlateRaw(recorderRef.current.all, rawLengthsRef.current, refs));
  }, []);

  const exportDiscovery = useCallback(async () => {
    const names = (id: string) => TILE_META.get(id)?.name ?? id;
    const text = discoveryToMarkdown(ecus, foundDids) + (correlation ? '\n' + correlationToMarkdown(correlation, names) : '');
    await shareText(`yaris-entdecker-${stamp()}.md`, text, 'text/markdown', 'Entdeckte Kennungen teilen');
  }, [ecus, foundDids, correlation, shareText]);

  const exportDiagnostics = useCallback(async () => {
    if (!diag) return;
    const live: Record<string, number | undefined> = {};
    for (const [id, v] of Object.entries(valuesRef.current)) live[id] = v.value;
    await shareText(
      `yaris-diagnose-${stamp()}.md`,
      diagnosticsToMarkdown(diag, assessLive(live)),
      'text/markdown',
      'Diagnose teilen',
    );
  }, [diag, shareText]);

  return {
    diag,
    diagBusy,
    diagError,
    runDiagnostics,
    exportDiagnostics,
    status,
    values,
    history,
    sourceKind,
    profile,
    profileId,
    selectProfile,
    recording,
    recorded,
    exportCsv,
    exportEvent,
    exportReport,
    exportTripReport,
    dismissTrip,
    startRecording,
    stopRecording,
    trip,
    startedAt,
    markNow,
    events,
    notes,
    setNotes,
    exportMessage,
    supported,
    activeIds,
    unsupportedNames,
    queryRate,
    batchSize,
    toyota,
    setToyota,
    ecus,
    foundDids,
    scan,
    watching,
    correlation,
    findEcus,
    startScan,
    stopScan,
    watchFound,
    analyse,
    exportDiscovery,
    connect,
    disconnect,
  };
}
