import type { Sample } from './session';

export interface SensorSummary {
  sensorId: string;
  n: number;
  min: number;
  max: number;
  mean: number;
  last: number;
  /** Least-squares trend in units per minute (0 if fewer than 3 samples). */
  slopePerMin: number;
  outOfRange: number;
}

/**
 * Compact description of a time window. This is what the AI layer receives
 * instead of the raw stream: a few numbers per sensor, not thousands of rows.
 */
export function summarizeWindow(samples: readonly Sample[], fromT: number, toT: number): SensorSummary[] {
  const groups = new Map<string, Sample[]>();
  for (const s of samples) {
    if (s.t < fromT || s.t > toT) continue;
    const g = groups.get(s.sensorId);
    if (g) g.push(s);
    else groups.set(s.sensorId, [s]);
  }

  const out: SensorSummary[] = [];
  for (const [sensorId, g] of groups) {
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let oor = 0;
    for (const s of g) {
      min = Math.min(min, s.value);
      max = Math.max(max, s.value);
      sum += s.value;
      if (s.outOfRange) oor++;
    }
    out.push({
      sensorId,
      n: g.length,
      min,
      max,
      mean: sum / g.length,
      last: g[g.length - 1].value,
      slopePerMin: slope(g) * 60_000,
      outOfRange: oor,
    });
  }
  return out;
}

function slope(g: Sample[]): number {
  if (g.length < 3) return 0;
  const t0 = g[0].t;
  const n = g.length;
  let sx = 0;
  let sy = 0;
  let sxy = 0;
  let sxx = 0;
  for (const s of g) {
    const x = s.t - t0;
    sx += x;
    sy += s.value;
    sxy += x * s.value;
    sxx += x * x;
  }
  const denom = n * sxx - sx * sx;
  return denom === 0 ? 0 : (n * sxy - sx * sy) / denom;
}
