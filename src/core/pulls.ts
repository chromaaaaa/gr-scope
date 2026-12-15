/**
 * Full-load "pulls": stretches of a log where the engine is pushed hard.
 * Finding them automatically makes drives comparable (cold vs warm, before vs
 * after a repair) with the same numbers every time.
 */
import type { Sample } from './session';

export interface SensorStats {
  min: number;
  max: number;
  mean: number;
  n: number;
}

export interface Pull {
  /** Epoch ms of the first and last active rpm sample. */
  start: number;
  end: number;
  durationS: number;
  rpmMax: number;
  /** Average rise of engine speed over the pull (rpm per second). */
  rpmRisePerS: number;
  /** Steepest fall of engine speed between two samples (rpm per second, negative). */
  rpmRateMin: number;
  /** Largest manifold pressure drop within any 1 s window (kPa), if pressure was logged. */
  maxMapDropKpa: number | null;
  stats: Record<string, SensorStats>;
}

export interface PullOptions {
  /** Engine speed from which a stretch counts (rpm). */
  rpmMin?: number;
  /** Throttle at least this open (%), judged only where throttle samples exist nearby. */
  throttleMin?: number;
  /** Gaps up to this length do not split a pull. */
  maxGapMs?: number;
  minDurationMs?: number;
}

const DEFAULTS: Required<PullOptions> = { rpmMin: 3500, throttleMin: 70, maxGapMs: 3000, minDurationMs: 2000 };

export function detectPulls(samples: readonly Sample[], options: PullOptions = {}): Pull[] {
  const o = { ...DEFAULTS, ...options };
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const rpm = sorted.filter((x) => x.sensorId === 'rpm');
  const throttle = sorted.filter((x) => x.sensorId === 'throttle');
  if (rpm.length < 2) return [];

  // Throttle at a given time: last sample within 2 s before it.
  let ti = 0;
  const throttleAt = (t: number): number | undefined => {
    while (ti + 1 < throttle.length && throttle[ti + 1].t <= t) ti++;
    const c = throttle[ti];
    return c && c.t <= t && t - c.t <= 2000 ? c.value : undefined;
  };

  const segments: Array<{ start: number; end: number }> = [];
  let cur: { start: number; end: number } | null = null;
  for (const r of rpm) {
    const thr = throttleAt(r.t);
    const active = r.value >= o.rpmMin && (thr === undefined || thr >= o.throttleMin);
    if (!active) continue;
    if (cur && r.t - cur.end <= o.maxGapMs) cur.end = r.t;
    else {
      if (cur) segments.push(cur);
      cur = { start: r.t, end: r.t };
    }
  }
  if (cur) segments.push(cur);

  return segments
    .filter((g) => g.end - g.start >= o.minDurationMs)
    .map((g) => describe(sorted, g.start, g.end));
}

function describe(sorted: Sample[], start: number, end: number): Pull {
  const inside = sorted.filter((x) => x.t >= start && x.t <= end);
  const stats: Record<string, SensorStats> = {};
  for (const s of inside) {
    const st = stats[s.sensorId];
    if (!st) stats[s.sensorId] = { min: s.value, max: s.value, mean: s.value, n: 1 };
    else {
      st.min = Math.min(st.min, s.value);
      st.max = Math.max(st.max, s.value);
      st.mean += (s.value - st.mean) / ++st.n;
    }
  }

  const rpm = inside.filter((x) => x.sensorId === 'rpm');
  let rateMin = 0;
  for (let i = 1; i < rpm.length; i++) {
    const dt = (rpm[i].t - rpm[i - 1].t) / 1000;
    if (dt >= 0.05 && dt <= 1.5) rateMin = Math.min(rateMin, (rpm[i].value - rpm[i - 1].value) / dt);
  }

  return {
    start,
    end,
    durationS: (end - start) / 1000,
    rpmMax: stats.rpm?.max ?? 0,
    rpmRisePerS: slope(rpm),
    rpmRateMin: rateMin,
    maxMapDropKpa: maxDrop(inside.filter((x) => x.sensorId === 'map'), 1000),
    stats,
  };
}

/** Least-squares slope of value over time, per second. */
function slope(g: Sample[]): number {
  if (g.length < 3) return 0;
  const t0 = g[0].t;
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (const s of g) {
    const x = (s.t - t0) / 1000;
    sx += x; sy += s.value; sxy += x * s.value; sxx += x * x;
  }
  const n = g.length;
  const d = n * sxx - sx * sx;
  return d === 0 ? 0 : (n * sxy - sx * sy) / d;
}

/** Largest fall from a peak to a later value within `windowMs`. */
function maxDrop(series: Sample[], windowMs: number): number | null {
  if (series.length < 2) return null;
  let worst = 0;
  for (let i = 0; i < series.length; i++) {
    let peak = series[i].value;
    for (let j = i + 1; j < series.length && series[j].t - series[i].t <= windowMs; j++) {
      worst = Math.max(worst, peak - series[j].value);
      peak = Math.max(peak, series[j].value);
    }
  }
  return worst;
}

export interface ComparisonRow {
  label: string;
  unit: string;
  a: number | null;
  b: number | null;
  delta: number | null;
}

/** Side-by-side numbers for two pulls (for example cold vs warm). */
export function comparePulls(a: Pull, b: Pull): ComparisonRow[] {
  const row = (label: string, unit: string, x: number | null, y: number | null): ComparisonRow => ({
    label,
    unit,
    a: x,
    b: y,
    delta: x === null || y === null ? null : y - x,
  });
  const out = [
    row('Dauer', 's', a.durationS, b.durationS),
    row('Maximale Drehzahl', 'U/min', a.rpmMax, b.rpmMax),
    row('Drehzahlanstieg im Schnitt', 'U/min/s', a.rpmRisePerS, b.rpmRisePerS),
    row('Stärkster Drehzahlabfall', 'U/min/s', a.rpmRateMin, b.rpmRateMin),
    row('Größter Saugrohrdruck-Einbruch (1 s)', 'kPa', a.maxMapDropKpa, b.maxMapDropKpa),
  ];
  for (const id of ['map', 'maf', 'rail', 'coolant', 'oil_temp']) {
    const x = a.stats[id], y = b.stats[id];
    if (x || y) {
      out.push(row(`${id} Maximum`, '', x?.max ?? null, y?.max ?? null));
      out.push(row(`${id} Minimum`, '', x?.min ?? null, y?.min ?? null));
    }
  }
  return out;
}

/** One sensor of one pull on a common time axis (seconds since the pull started). */
export function alignPull(samples: readonly Sample[], pull: Pull, sensorId: string): Array<{ x: number; y: number }> {
  return samples
    .filter((s) => s.sensorId === sensorId && s.t >= pull.start && s.t <= pull.end)
    .sort((p, q) => p.t - q.t)
    .map((s) => ({ x: (s.t - pull.start) / 1000, y: s.value }));
}
