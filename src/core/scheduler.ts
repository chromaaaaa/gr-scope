/**
 * Query scheduler.
 *
 * An ELM-type adapter manages roughly 10-20 requests per second in total, so
 * the app cannot poll everything as fast as it would like. Each active sensor
 * has a target rate (Hz).
 *
 *  - A sensor is only eligible once its interval (1 / hz) has passed, so a
 *    sparse profile really is sparse and does not load the ECU needlessly.
 *  - Among eligible sensors the one with the lowest "pass" value goes first;
 *    serving a sensor raises its pass by 1 / hz (stride scheduling). When the
 *    bus cannot keep up, every sensor therefore slows down in proportion to
 *    its target rate instead of the slow ones starving or all becoming equal.
 *
 * Two modes. "Paced" (above) keeps every sensor at its target rate and idles in between, for sparse
 * profiles. "Full speed" never idles: the bus is always busy and the target rates only act as weights,
 * so a sensor with twice the target gets twice the share of whatever the adapter can deliver.
 */
import type { Sensor } from './catalog';

export interface ProfileEntry {
  sensorId: string;
  hz: number;
}

export interface Profile {
  id: string;
  name: string;
  description: string;
  entries: ProfileEntry[];
  /** Also read every other standard value the car reports, slowly. */
  everything?: boolean;
  /** Keep the exact rates and idle in between (sparse profile) instead of running the bus at full speed. */
  paced?: boolean;
}

/** Slow rate for the values a profile does not list but the car supports. */
export const FILL_HZ = 0.2;

/** `entries` plus every supported standard sensor not yet in it, at a slow rate. */
export function fillWithSupported(
  entries: ProfileEntry[],
  catalog: Iterable<Sensor>,
  supportedIds: ReadonlySet<string>,
): ProfileEntry[] {
  const have = new Set(entries.map((e) => e.sensorId));
  const out = [...entries];
  for (const s of catalog) {
    if (s.source === 'standard' && supportedIds.has(s.id) && !have.has(s.id)) out.push({ sensorId: s.id, hz: FILL_HZ });
  }
  return out;
}

export const MIN_HZ = 0.05;
export const MAX_HZ = 10;
export const MAX_ACTIVE_SENSORS = 64;

interface State {
  sensorId: string;
  hz: number;
  lastDone: number; // ms, -Infinity = never
  completed: number;
  penaltyUntil: number;
  pass: number;
}

export class Scheduler {
  private states = new Map<string, State>();
  private startedAt = 0;

  setProfile(entries: ProfileEntry[], now: number): void {
    let vtime = Infinity;
    for (const s of this.states.values()) vtime = Math.min(vtime, s.pass);
    if (!Number.isFinite(vtime)) vtime = 0;

    const next = new Map<string, State>();
    for (const e of entries.slice(0, MAX_ACTIVE_SENSORS)) {
      const hz = Math.min(Math.max(e.hz, MIN_HZ), MAX_HZ);
      const old = this.states.get(e.sensorId);
      next.set(e.sensorId, {
        sensorId: e.sensorId,
        hz,
        lastDone: old?.lastDone ?? -Infinity,
        completed: old?.completed ?? 0,
        penaltyUntil: old?.penaltyUntil ?? 0,
        pass: old?.pass ?? vtime, // newcomers start level with the current front-runner
      });
    }
    this.states = next;
    this.startedAt = now;
  }

  get activeIds(): string[] {
    return [...this.states.keys()];
  }

  /** Paced: sensors wait for their interval. Full speed: the bus is never left idle. */
  paced = true;

  /** The sensor that should be queried now, or null if nothing is due yet. */
  next(now: number): string | null {
    let best: State | null = null;
    for (const s of this.states.values()) {
      if (!this.eligible(s, now)) continue;
      if (best === null || s.pass < best.pass) best = s;
    }
    return best ? best.sensorId : null;
  }

  /**
   * The sensors to ask for in one request: the usual next sensor first, then the most deserving others that
   * `accept` (it sees what has been chosen so far, so it can keep two sensors with the same PID apart).
   * A first sensor that cannot share a request is returned alone.
   */
  nextBatch(now: number, max: number, accept: (id: string, chosen: readonly string[]) => boolean): string[] {
    const first = this.next(now);
    if (first === null) return [];
    if (max <= 1 || !accept(first, [])) return [first];
    const chosen = [first];
    const others = [...this.states.values()]
      .filter((s) => s.sensorId !== first && this.eligible(s, now))
      .sort((a, b) => a.pass - b.pass);
    for (const s of others) {
      if (chosen.length >= max) break;
      if (accept(s.sensorId, chosen)) chosen.push(s.sensorId);
    }
    return chosen;
  }

  /** How long to wait until some sensor becomes due (1..100 ms). */
  nextDelay(now: number): number {
    let soonest = Infinity;
    for (const s of this.states.values()) {
      const due = this.paced
        ? Math.max(s.penaltyUntil, s.lastDone === -Infinity ? 0 : s.lastDone + 1000 / s.hz)
        : s.penaltyUntil;
      soonest = Math.min(soonest, due);
    }
    if (!Number.isFinite(soonest)) return 100;
    return Math.min(100, Math.max(1, Math.ceil(soonest - now)));
  }

  /**
   * Record a finished query. `startedAt` is when it was sent: intervals are
   * measured start-to-start, so the achieved rate matches the target even
   * though every request takes time.
   */
  markDone(sensorId: string, now: number, startedAt: number = now): void {
    const s = this.states.get(sensorId);
    if (!s) return;
    s.lastDone = startedAt;
    s.completed += 1;
    s.pass += 1 / s.hz;
  }

  /** Back off a sensor that answered "no data" or failed, so it cannot hog the bus. */
  markFailed(sensorId: string, now: number, backoffMs: number): void {
    const s = this.states.get(sensorId);
    if (!s) return;
    s.lastDone = now;
    s.penaltyUntil = now + backoffMs;
  }

  /** Measured rate per sensor since the profile was set (queries / second). */
  achievedRates(now: number): Record<string, number> {
    const seconds = Math.max((now - this.startedAt) / 1000, 1e-6);
    const out: Record<string, number> = {};
    for (const s of this.states.values()) out[s.sensorId] = s.completed / seconds;
    return out;
  }

  private eligible(s: State, now: number): boolean {
    if (now < s.penaltyUntil) return false;
    if (!this.paced) return true;
    return s.lastDone === -Infinity || now - s.lastDone >= 1000 / s.hz;
  }
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

export const BUILTIN_PROFILES: Profile[] = [
  {
    id: 'all',
    name: 'Alles',
    everything: true,
    description:
      'Liest alle Standardwerte, die dein Auto meldet. Drehzahl, Ladedruck, Gas und Luftmasse schneller, alles andere langsam nebenbei. Werte, die das Auto nicht kennt, werden automatisch ausgelassen. Je mehr Werte, desto seltener kommt jeder einzelne.',
    entries: [
      { sensorId: 'rpm', hz: 5 },
      { sensorId: 'map', hz: 5 },
      { sensorId: 'boost_act', hz: 2.5 },
      { sensorId: 'throttle', hz: 3 },
      { sensorId: 'load', hz: 2 },
      { sensorId: 'maf', hz: 2 },
      { sensorId: 'timing', hz: 2 },
      { sensorId: 'speed', hz: 1 },
      { sensorId: 'stft', hz: 1 },
      { sensorId: 'lambda_cmd', hz: 1 },
      { sensorId: 'rail', hz: 1 },
      { sensorId: 'abs_load', hz: 0.5 },
      { sensorId: 'fuel_rate', hz: 0.5 },
      { sensorId: 'coolant', hz: 0.5 },
      { sensorId: 'iat', hz: 0.5 },
      { sensorId: 'oil_temp', hz: 0.3 },
      { sensorId: 'battery', hz: 0.3 },
      { sensorId: 'ltft', hz: 0.3 },
      { sensorId: 'baro', hz: 0.2 },
      { sensorId: 'ambient', hz: 0.1 },
      { sensorId: 'fuel_level', hz: 0.1 },
      { sensorId: 'runtime', hz: 0.1 },
    ],
  },
  {
    id: 'daily',
    paced: true,
    name: 'Alltag',
    description: 'Sparsames Grundprofil: wenige Werte, selten abgefragt.',
    entries: [
      { sensorId: 'rpm', hz: 2 },
      { sensorId: 'speed', hz: 1 },
      { sensorId: 'coolant', hz: 0.5 },
      { sensorId: 'oil_temp', hz: 0.3 },
      { sensorId: 'battery', hz: 0.3 },
      { sensorId: 'fuel_level', hz: 0.1 },
    ],
  },
  {
    id: 'track',
    name: 'Rennstrecke',
    description: 'Schnelle Werte für Ladedruck und Motor, Temperaturen nebenbei.',
    entries: [
      { sensorId: 'rpm', hz: 6 },
      { sensorId: 'map', hz: 6 },
      { sensorId: 'boost_act', hz: 3 },
      { sensorId: 'throttle', hz: 4 },
      { sensorId: 'timing', hz: 3 },
      { sensorId: 'load', hz: 3 },
      { sensorId: 'speed', hz: 2 },
      { sensorId: 'coolant', hz: 0.7 },
      { sensorId: 'oil_temp', hz: 0.7 },
      { sensorId: 'iat', hz: 0.7 },
      { sensorId: 'baro', hz: 0.2 },
    ],
  },
  {
    id: 'race',
    name: 'Race',
    description: 'Alles, was die Seiten des Race-Modus zeigen: Drehzahl, Ladedruck, Gas, Tempo, Zündwinkel, Last, Luftmasse und Temperaturen.',
    entries: [
      { sensorId: 'rpm', hz: 8 },
      { sensorId: 'map', hz: 8 },
      { sensorId: 'boost_act', hz: 4 },
      { sensorId: 'throttle', hz: 4 },
      { sensorId: 'speed', hz: 2 },
      { sensorId: 'timing', hz: 2 },
      { sensorId: 'load', hz: 2 },
      { sensorId: 'maf', hz: 2 },
      { sensorId: 'coolant', hz: 0.7 },
      { sensorId: 'oil_temp', hz: 0.7 },
      { sensorId: 'iat', hz: 0.5 },
      { sensorId: 'cat_b1s1', hz: 0.3 },
      { sensorId: 'ambient', hz: 0.2 },
      { sensorId: 'baro', hz: 0.2 },
    ],
  },
  {
    id: 'cut',
    name: 'Schnitt-Jäger',
    description: 'Für Leistungsschnitte unter Volllast: wenige Werte, dafür schnell. Die Ereignis-Aufnahme schaut mit.',
    entries: [
      { sensorId: 'rpm', hz: 5 },
      { sensorId: 'map', hz: 5 },
      { sensorId: 'throttle', hz: 3 },
      { sensorId: 'maf', hz: 3 },
      { sensorId: 'rail', hz: 2 },
      { sensorId: 'coolant', hz: 0.3 },
      { sensorId: 'oil_temp', hz: 0.3 },
    ],
  },
  {
    id: 'cut_gr',
    name: 'Schnitt-Jäger + Toyota',
    description:
      'Wie Schnitt-Jäger, plus ungeprüfte Toyota-Werte (Gaspedal, Rohwerte Kraftstoffdruck, Aussetzer). Nur wenn die Toyota-Werte beim Verbinden aktiviert sind.',
    entries: [
      { sensorId: 'rpm', hz: 5 },
      { sensorId: 'map', hz: 5 },
      { sensorId: 'throttle', hz: 3 },
      { sensorId: 'gr_accel', hz: 3 },
      { sensorId: 'maf', hz: 3 },
      { sensorId: 'rail', hz: 2 },
      { sensorId: 'gr_raw_1f6d', hz: 2 },
      { sensorId: 'gr_raw_10cd', hz: 2 },
      { sensorId: 'gr_misfire1', hz: 1 },
      { sensorId: 'coolant', hz: 0.3 },
      { sensorId: 'oil_temp', hz: 0.3 },
    ],
  },
  {
    id: 'diagnose',
    name: 'Diagnose',
    description: 'Gemisch und Kraftstoffsystem im Blick: Trims, Lambda, Last.',
    entries: [
      { sensorId: 'rpm', hz: 3 },
      { sensorId: 'stft', hz: 2 },
      { sensorId: 'ltft', hz: 1 },
      { sensorId: 'lambda_cmd', hz: 2 },
      { sensorId: 'maf', hz: 3 },
      { sensorId: 'map', hz: 3 },
      { sensorId: 'load', hz: 2 },
      { sensorId: 'rail', hz: 1 },
      { sensorId: 'battery', hz: 0.5 },
      { sensorId: 'coolant', hz: 0.5 },
      { sensorId: 'iat', hz: 0.5 },
    ],
  },
];

/**
 * Validate a profile that came from somewhere untrusted (the AI layer, a file).
 * Unknown or unsupported sensors are dropped, rates are clamped, the sensor
 * count is capped. The result is always safe to hand to `Scheduler.setProfile`.
 */
export function sanitizeProfile(
  entries: ProfileEntry[],
  catalog: ReadonlyMap<string, Sensor>,
  supportedIds?: ReadonlySet<string>,
): { entries: ProfileEntry[]; dropped: Array<{ sensorId: string; reason: string }> } {
  const dropped: Array<{ sensorId: string; reason: string }> = [];
  const kept = new Map<string, ProfileEntry>();
  for (const e of entries) {
    if (typeof e?.sensorId !== 'string' || !catalog.has(e.sensorId)) {
      dropped.push({ sensorId: String(e?.sensorId), reason: 'unknown sensor' });
      continue;
    }
    if (supportedIds && !supportedIds.has(e.sensorId)) {
      dropped.push({ sensorId: e.sensorId, reason: 'not supported by this car' });
      continue;
    }
    if (!Number.isFinite(e.hz)) {
      dropped.push({ sensorId: e.sensorId, reason: 'invalid rate' });
      continue;
    }
    if (kept.size >= MAX_ACTIVE_SENSORS && !kept.has(e.sensorId)) {
      dropped.push({ sensorId: e.sensorId, reason: 'too many sensors' });
      continue;
    }
    kept.set(e.sensorId, { sensorId: e.sensorId, hz: Math.min(Math.max(e.hz, MIN_HZ), MAX_HZ) });
  }
  return { entries: [...kept.values()], dropped };
}
