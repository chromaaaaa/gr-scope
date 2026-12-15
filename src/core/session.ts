/**
 * A live measuring session: initialises the adapter, finds out which standard
 * PIDs the car supports, then polls the selected sensors according to the
 * scheduler and emits decoded samples.
 */
import { DERIVED_SENSORS, Sensor, batchPid, decodeValue } from './catalog';
import { BlockedCommandError, normalize } from './safety';
import { type DiagnosticReport, readDiagnostics } from './diagnose';
import { ElmClient, ElmError } from './elm327';
import { ProfileEntry, Scheduler, fillWithSupported, sanitizeProfile } from './scheduler';

export interface Sample {
  /** Epoch milliseconds. */
  t: number;
  sensorId: string;
  value: number;
  /** Outside the sensor's plausible range (flagged, still recorded). */
  outOfRange: boolean;
  derived?: boolean;
}

export type SessionState = 'idle' | 'connecting' | 'running' | 'stopped' | 'error';

export interface SessionStatus {
  state: SessionState;
  message?: string;
}

export interface SessionOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Bits of a "PIDs supported" answer (4 bytes) -> list of PID numbers. */
export function parseSupportedPids(base: number, payload: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < 32; i++) {
    const byte = payload[i >> 3];
    if (byte === undefined) break;
    if (byte & (0x80 >> (i & 7))) out.push(base + i + 1);
  }
  return out;
}

export class Session {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly byId: Map<string, Sensor>;
  private readonly scheduler = new Scheduler();
  private readonly sampleListeners = new Set<(s: Sample) => void>();
  private readonly statusListeners = new Set<(s: SessionStatus) => void>();
  private readonly latest = new Map<string, number>();
  private running = false;
  private loopDone: Promise<void> = Promise.resolve();
  private consecutiveFailures = 0;
  /** How many PIDs go into one request. 1 until the probe at connect time shows the car can do more. */
  private maxBatch = 1;
  private batchMisses = 0;
  private readonly tasks: Array<{ run: () => Promise<void>; cancel: (e: Error) => void }> = [];

  /** Sensor ids the car answers (standard PIDs discovered; manufacturer ones assumed). */
  public supportedIds = new Set<string>();
  public status: SessionStatus = { state: 'idle' };

  constructor(
    private readonly elm: ElmClient,
    sensors: Sensor[],
    options: SessionOptions = {},
  ) {
    this.byId = new Map(sensors.map((s) => [s.id, s]));
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  onSample(cb: (s: Sample) => void): () => void {
    this.sampleListeners.add(cb);
    return () => this.sampleListeners.delete(cb);
  }

  onStatus(cb: (s: SessionStatus) => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  /** PIDs per request that the car handles (1 = one by one). */
  get batchSize(): number {
    return this.maxBatch;
  }

  get activeSensorIds(): string[] {
    return this.scheduler.activeIds;
  }

  achievedRates(): Record<string, number> {
    return this.scheduler.achievedRates(this.now());
  }

  /** Connect, discover supported sensors and start polling `entries`. */
  async start(entries: ProfileEntry[], fill = false, paced = false): Promise<void> {
    if (this.running) return;
    this.setStatus({ state: 'connecting' });
    try {
      await this.elm.connect();
      await this.discoverSupported();
    } catch (e) {
      this.setStatus({ state: 'error', message: describe(e) });
      await this.elm.close().catch(() => undefined);
      throw e;
    }
    this.setProfile(entries, fill, paced);
    await this.probeBatch();
    this.running = true;
    this.consecutiveFailures = 0;
    this.setStatus({ state: 'running' });
    this.loopDone = this.loop().finally(() => this.cancelTasks());
  }

  async stop(): Promise<void> {
    if (!this.running && this.status.state !== 'error') {
      await this.elm.close().catch(() => undefined);
      return;
    }
    this.running = false;
    await this.loopDone;
    await this.elm.close().catch(() => undefined);
    if (this.status.state !== 'error') this.setStatus({ state: 'stopped' });
  }

  /**
   * Read trouble codes, monitor status and vehicle info. Runs between two sensor requests
   * so the adapter never sees two conversations at once.
   */
  readDiagnostics(): Promise<DiagnosticReport> {
    return this.inLoop(() => readDiagnostics(this.elm, Date.now()));
  }

  private cancelTasks(): void {
    for (let t = this.tasks.shift(); t; t = this.tasks.shift()) t.cancel(new Error('Verbindung beendet'));
  }

  private inLoop<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.running) return Promise.reject(new Error('Keine laufende Verbindung'));
    return new Promise<T>((resolve, reject) => {
      this.tasks.push({
        run: async () => {
          try {
            resolve(await fn());
          } catch (e) {
            reject(e);
          }
        },
        cancel: reject,
      });
    });
  }

  /**
   * Run a longer job that needs the adapter to itself (e.g. a scan). Live polling pauses meanwhile.
   * The job gets the adapter client and must keep to the read-only gate like everything else.
   */
  runExclusive<T>(job: (elm: ElmClient) => Promise<T>): Promise<T> {
    return this.inLoop(() => job(this.elm));
  }

  /** Add sensors found while connected (discovered raw values). They count as supported: the car cannot be asked. */
  registerSensors(sensors: Sensor[]): void {
    for (const s of sensors) {
      this.byId.set(s.id, s);
      this.supportedIds.add(s.id);
    }
  }

  /** Replace the active sensor selection. Returns what had to be dropped. */
  setProfile(entries: ProfileEntry[], fill = false, paced = false): Array<{ sensorId: string; reason: string }> {
    this.scheduler.paced = paced;
    const { entries: clean, dropped } = sanitizeProfile(entries, this.byId, this.supportedIds);
    if (fill) {
      // Everything else the car reports, slowly. Room is capped by MAX_ACTIVE_SENSORS inside sanitizeProfile.
      const all = sanitizeProfile(fillWithSupported(clean, this.byId.values(), this.supportedIds), this.byId, this.supportedIds);
      this.scheduler.setProfile(all.entries, this.now());
      return dropped;
    }
    this.scheduler.setProfile(clean, this.now());
    return dropped;
  }

  // -------------------------------------------------------------------------

  private async discoverSupported(): Promise<void> {
    const pids = new Set<number>();
    for (let base = 0x00; base <= 0xc0; base += 0x20) {
      let payload: number[];
      try {
        payload = await this.elm.query(`01${base.toString(16).padStart(2, '0')}`.toUpperCase());
      } catch (e) {
        if (e instanceof ElmError && (e.code === 'no_data' || e.code === 'negative_response')) break;
        throw e;
      }
      for (const p of parseSupportedPids(base, payload)) pids.add(p);
      if (!pids.has(base + 0x20)) break; // car says there is no further range
    }

    this.supportedIds = new Set<string>();
    for (const s of this.byId.values()) {
      if (s.source === 'manufacturer') {
        this.supportedIds.add(s.id); // cannot be discovered; failures are handled while polling
        continue;
      }
      const req = normalize(s.request);
      if (req.startsWith('01') && pids.has(parseInt(req.slice(2, 4), 16))) this.supportedIds.add(s.id);
    }
  }

  /** Can this sensor share a request with the ones already chosen? (Not two sensors on the same PID.) */
  private readonly canBatch = (id: string, chosen: readonly string[]): boolean => {
    const sensor = this.byId.get(id);
    const pid = sensor ? batchPid(sensor) : null;
    if (!pid) return false;
    return !chosen.some((c) => {
      const o = this.byId.get(c);
      return o ? batchPid(o) === pid : false;
    });
  };

  /**
   * Find out how many PIDs per request the car answers: ask for as many selected values as possible in one go and
   * check that every one came back. Any trouble just means "one by one", which always works.
   */
  private async probeBatch(): Promise<void> {
    this.maxBatch = 1;
    this.batchMisses = 0;
    const pids: string[] = [];
    for (const id of this.scheduler.activeIds) {
      const sensor = this.byId.get(id);
      const pid = sensor ? batchPid(sensor) : null;
      if (pid && !pids.includes(pid)) pids.push(pid);
      if (pids.length === 6) break;
    }
    if (pids.length < 2) return;
    const sizes = [...new Set([pids.length, Math.min(pids.length, 4), 2])].sort((a, b) => b - a);
    for (const n of sizes) {
      try {
        const got = await this.elm.queryMulti(pids.slice(0, n));
        if (got.size === n) {
          this.maxBatch = n;
          return;
        }
      } catch {
        // not supported at this size; try a smaller one
      }
    }
  }

  private async loop(): Promise<void> {
    while (this.running) {
      // Full speed must never starve the rest of the app (timers, screen updates): hand control back each round.
      if (!this.scheduler.paced) await this.sleep(0);
      const task = this.tasks.shift();
      if (task) {
        await task.run();
        continue;
      }
      const ids =
        this.maxBatch > 1
          ? this.scheduler.nextBatch(this.now(), this.maxBatch, this.canBatch)
          : [this.scheduler.next(this.now())].filter((x): x is string => x !== null);
      if (ids.length === 0) {
        await this.sleep(this.scheduler.nextDelay(this.now()));
        continue;
      }
      if (ids.length > 1) {
        await this.runBatch(ids);
        continue;
      }
      const id = ids[0];
      const sensor = this.byId.get(id);
      if (!sensor) {
        this.scheduler.markFailed(id, this.now(), 60_000);
        continue;
      }
      const startedAt = this.now();
      try {
        const payload = await this.elm.query(sensor.request, sensor.header);
        const value = decodeValue(sensor.decode, payload);
        if (value === null) {
          // The ECU answered, but with fewer bytes than the definition expects (typical for
          // unverified manufacturer entries). Not an adapter fault: park the sensor.
          this.scheduler.markFailed(id, this.now(), 30_000);
          continue;
        }
        this.scheduler.markDone(id, this.now(), startedAt);
        this.consecutiveFailures = 0;
        this.emitSample(sensor, value);
      } catch (e) {
        if (!this.running) break;
        this.handleFailure([id], e);
      }
    }
  }

  /** Several sensors in one request. All values of one answer share one timestamp. */
  private async runBatch(ids: string[]): Promise<void> {
    const sensors = ids.map((id) => this.byId.get(id)!);
    const pids = sensors.map((s) => batchPid(s)!);
    const startedAt = this.now();
    let got: Map<string, number[]>;
    try {
      got = await this.elm.queryMulti(pids);
    } catch (e) {
      if (!this.running) return;
      if (e instanceof ElmError && (e.code === 'no_data' || e.code === 'negative_response' || e.code === 'unexpected_response')) {
        this.noteBatchMiss(); // the car does not take combined requests (any more): fall back to one by one
        return;
      }
      this.handleFailure(ids, e);
      return;
    }
    const t = this.now();
    let answered = 0;
    sensors.forEach((sensor, i) => {
      const data = got.get(pids[i]);
      const value = data ? decodeValue(sensor.decode, data) : null;
      if (value === null) {
        // Parked only when the answer clearly came as a combined one (it holds other values):
        // then this PID is the odd one out. Otherwise the whole request is the problem (noteBatchMiss).
        if (got.size >= 2) this.scheduler.markFailed(sensor.id, t, 60_000);
        return;
      }
      answered++;
      this.scheduler.markDone(sensor.id, t, startedAt);
      this.emitSample(sensor, value);
    });
    if (answered > 0) this.consecutiveFailures = 0;
    if (got.size < 2) this.noteBatchMiss();
    else this.batchMisses = 0;
  }

  private noteBatchMiss(): void {
    this.batchMisses += 1;
    if (this.batchMisses >= 2) this.maxBatch = 1;
  }

  /** Common reaction to an error of a request for `ids` (see the comments on the branches). */
  private handleFailure(ids: string[], e: unknown): void {
    const t = this.now();
    const park = (ms: number) => ids.forEach((id) => this.scheduler.markFailed(id, t, ms));
    if (e instanceof BlockedCommandError) {
      park(3_600_000);
    } else if (e instanceof ElmError && (e.code === 'no_data' || e.code === 'negative_response')) {
      park(30_000);
    } else if (e instanceof ElmError && (e.code === 'timeout' || e.code === 'bus_error' || e.code === 'unexpected_response')) {
      // A silent adapter is a connection problem, not a sensor problem: retry quickly
      // and give up after a few misses instead of parking the sensor.
      const silent = e.code === 'timeout';
      park(silent ? 200 : 1_000);
      this.consecutiveFailures += silent ? 2 : 1;
      if (this.consecutiveFailures >= 8) {
        this.running = false;
        this.setStatus({ state: 'error', message: 'Adapter antwortet nicht mehr (Verbindung getrennt?)' });
      }
    } else {
      this.running = false;
      this.setStatus({ state: 'error', message: describe(e) });
    }
  }

  private emitSample(sensor: Sensor, value: number): void {
    const t = this.now();
    this.latest.set(sensor.id, value);
    this.emit({ t, sensorId: sensor.id, value, outOfRange: value < sensor.min || value > sensor.max });

    // Derived: boost (bar) = (absolute pressure - ambient pressure) / 100.
    // Prefers the car's own boost sensor (PID 70) over the manifold pressure when it reports one.
    if (sensor.id === 'map' || sensor.id === 'baro' || sensor.id === 'boost_act') {
      const absId = this.latest.has('boost_act') ? 'boost_act' : 'map';
      if (sensor.id === 'baro' || sensor.id === absId) {
        const abs = this.latest.get(absId);
        if (abs !== undefined) {
          const baro = this.latest.get('baro') ?? 101.3; // standard atmosphere until the car reports it
          const boost = (abs - baro) / 100;
          const d = DERIVED_SENSORS.find((x) => x.id === 'boost');
          this.emit({
            t,
            sensorId: 'boost',
            value: boost,
            outOfRange: d ? boost < d.min || boost > d.max : false,
            derived: true,
          });
        }
      }
    }
  }

  private emit(s: Sample): void {
    for (const cb of this.sampleListeners) cb(s);
  }

  private setStatus(s: SessionStatus): void {
    this.status = s;
    for (const cb of this.statusListeners) cb(s);
  }
}

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
