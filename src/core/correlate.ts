/**
 * Works out what a raw manufacturer value might mean by checking which known sensor it moves with.
 *
 * Both series are put on a common time grid (last known value held for a few seconds), then Pearson's
 * correlation is computed for the whole raw number and for each of its bytes. A strong match yields a
 * suggested formula "known value = a * raw + b". This is a hint to be checked by hand, never a fact:
 * two things that rise during the same drive correlate without being the same thing.
 */
import type { Sample } from './session';

export interface Suggestion {
  /** Raw sensor id (dx_...). */
  sensorId: string;
  /** "AB" = the whole raw number, "A" = first byte, "B" = second byte, ... */
  variant: string;
  /** The whole raw value matched (not just one byte of it). */
  whole: boolean;
  refId: string;
  /** Correlation, -1..1. */
  r: number;
  /** known value ≈ a * raw + b */
  a: number;
  b: number;
  /** Aligned points the result is based on. */
  n: number;
}

export interface CorrelationResult {
  suggestions: Suggestion[];
  /** Raw values that never changed during the recording. */
  constant: string[];
  /** Raw values that changed but matched no known value well. */
  unmatched: string[];
  /** Raw values with too few readings to judge. */
  tooFew: string[];
}

export interface CorrelateOptions {
  /** Grid step in ms. */
  binMs?: number;
  /** A held value older than this is treated as missing. */
  maxAgeMs?: number;
  minPoints?: number;
  minR?: number;
}

const LETTERS = 'ABCD';

function byteOf(value: number, length: number, index: number): number {
  return Math.floor(value / 2 ** (8 * (length - 1 - index))) % 256;
}

interface Series {
  t: number[];
  v: number[];
}

function sample(series: Series, grid: number[], maxAge: number): Array<number | null> {
  const out: Array<number | null> = [];
  let j = -1;
  for (const g of grid) {
    while (j + 1 < series.t.length && series.t[j + 1] <= g) j++;
    out.push(j >= 0 && g - series.t[j] <= maxAge ? series.v[j] : null);
  }
  return out;
}

function pearson(xs: Array<number | null>, ys: Array<number | null>): { r: number; a: number; b: number; n: number } | null {
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    const y = ys[i];
    if (x === null || y === null) continue;
    n++;
    sx += x;
    sy += y;
  }
  if (n < 2) return null;
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    const y = ys[i];
    if (x === null || y === null) continue;
    sxx += (x - mx) ** 2;
    syy += (y - my) ** 2;
    sxy += (x - mx) * (y - my);
  }
  if (sxx === 0 || syy === 0) return null;
  const a = sxy / sxx;
  return { r: sxy / Math.sqrt(sxx * syy), a, b: my - a * mx, n };
}

/**
 * @param samples every recorded sample of the drive
 * @param rawLengths raw sensor id -> number of bytes of its value
 * @param refIds the known sensors to compare against
 */
export function correlateRaw(
  samples: readonly Sample[],
  rawLengths: ReadonlyMap<string, number>,
  refIds: readonly string[],
  options: CorrelateOptions = {},
): CorrelationResult {
  const binMs = options.binMs ?? 500;
  const maxAge = options.maxAgeMs ?? 3000;
  const minPoints = options.minPoints ?? 20;
  const minR = options.minR ?? 0.85;

  const by = new Map<string, Series>();
  let t0 = Infinity;
  let t1 = -Infinity;
  for (const s of [...samples].sort((p, q) => p.t - q.t)) {
    let ser = by.get(s.sensorId);
    if (!ser) by.set(s.sensorId, (ser = { t: [], v: [] }));
    ser.t.push(s.t);
    ser.v.push(s.value);
    t0 = Math.min(t0, s.t);
    t1 = Math.max(t1, s.t);
  }
  const grid: number[] = [];
  if (Number.isFinite(t0)) for (let t = t0; t <= t1; t += binMs) grid.push(t);

  const refs = refIds
    .map((id) => ({ id, series: by.get(id) }))
    .filter((r): r is { id: string; series: Series } => !!r.series && new Set(r.series.v).size > 1)
    .map((r) => ({ id: r.id, held: sample(r.series, grid, maxAge) }));

  const result: CorrelationResult = { suggestions: [], constant: [], unmatched: [], tooFew: [] };
  for (const [id, length] of rawLengths) {
    const ser = by.get(id);
    if (!ser || ser.v.length < minPoints) {
      result.tooFew.push(id);
      continue;
    }
    if (new Set(ser.v).size < 2) {
      result.constant.push(id);
      continue;
    }
    const variants: Array<{ name: string; whole: boolean; series: Series }> = [{ name: LETTERS.slice(0, length), whole: true, series: ser }];
    if (length > 1) {
      for (let i = 0; i < length; i++) {
        variants.push({ name: LETTERS[i], whole: false, series: { t: ser.t, v: ser.v.map((v) => byteOf(v, length, i)) } });
      }
    }
    let best: Suggestion | null = null;
    for (const variant of variants) {
      if (new Set(variant.series.v).size < 2) continue;
      const held = sample(variant.series, grid, maxAge);
      for (const ref of refs) {
        const p = pearson(held, ref.held);
        if (!p || p.n < minPoints || Math.abs(p.r) < minR) continue;
        // Prefer the stronger match; on a near tie keep the whole value over a single byte.
        if (!best || Math.abs(p.r) > Math.abs(best.r) + 0.01) {
          best = { sensorId: id, variant: variant.name, whole: variant.whole, refId: ref.id, r: p.r, a: p.a, b: p.b, n: p.n };
        }
      }
    }
    if (best) result.suggestions.push(best);
    else result.unmatched.push(id);
  }
  result.suggestions.sort((p, q) => Math.abs(q.r) - Math.abs(p.r));
  return result;
}

const num = (x: number) => (Math.abs(x) >= 100 ? x.toFixed(1) : x.toPrecision(3)).replace('.', ',');

/** "0,25 × Roh − 3,00" */
export function formulaText(a: number, b: number): string {
  return `${num(a)} × Roh ${b < 0 ? '−' : '+'} ${num(Math.abs(b))}`;
}

export const partText = (s: Suggestion): string => (s.whole ? 'ganzer Wert' : `Byte ${s.variant}`);

export function correlationToMarkdown(res: CorrelationResult, nameOf: (id: string) => string): string {
  const out = ['## Vergleich mit bekannten Werten', '', 'Hinweise, keine Gewissheit: Werte, die gleichzeitig steigen und fallen, passen auch zufällig zusammen.', ''];
  if (res.suggestions.length === 0) out.push('Kein Rohwert passt eindeutig zu einem bekannten Wert.');
  for (const s of res.suggestions) {
    out.push(
      `- ${nameOf(s.sensorId)}, ${partText(s)}: folgt ${nameOf(s.refId)}, r = ${num(s.r)}, ${s.n} Punkte. ` +
        `${nameOf(s.refId)} ≈ ${formulaText(s.a, s.b)}`,
    );
  }
  if (res.constant.length) out.push('', `Konstant (nie verändert): ${res.constant.map(nameOf).join(', ')}`);
  if (res.unmatched.length) out.push('', `Ohne Treffer: ${res.unmatched.map(nameOf).join(', ')}`);
  if (res.tooFew.length) out.push('', `Zu wenige Messwerte: ${res.tooFew.map(nameOf).join(', ')}`);
  return out.join('\n') + '\n';
}
