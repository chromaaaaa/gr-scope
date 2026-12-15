/**
 * Evaluation of one whole drive: everything that was logged between "connect" and "end".
 *
 * The result states what the data shows and under which conditions. It never names a cause:
 * thresholds are starting values of the app, not Toyota specifications.
 */
import { type Finding, THRESHOLDS } from './diagnose';
import type { CutEvent } from './events';
import { type Pull, detectPulls } from './pulls';
import { DEFAULT_LIMITS } from './race';
import type { SensorMeta } from './recorder';
import { type StartConditions, conditionsAtStart } from './report';
import type { Sample } from './session';

export interface TripSensorStats {
  id: string;
  name: string;
  unit: string;
  n: number;
  min: number;
  max: number;
  mean: number;
  outOfRange: number;
  /** Longest stretch without a value while the drive ran (s). */
  maxGapS: number;
}

export interface EventContext {
  event: CutEvent;
  /** Values at the moment of the event (last value up to 3 s before). */
  at: Partial<Record<'rpm' | 'throttle' | 'map' | 'boost' | 'coolant' | 'speed' | 'oil_temp', number>>;
  /** Index into `pulls` if the event happened inside a full-load pull. */
  pullIndex: number | null;
}

export interface TripEvaluation {
  startedAt: number;
  endedAt: number;
  durationS: number;
  sampleCount: number;
  sourceLabel: string;
  endedBy: 'user' | 'lost';
  conditions: StartConditions;
  stats: TripSensorStats[];
  peaks: { rpm?: number; boost?: number; speed?: number; coolant?: number; oil?: number; intake?: number };
  /** Seconds after the start until the coolant first reached the warm threshold; null if never. */
  warmAtS: number | null;
  pulls: Pull[];
  events: EventContext[];
  /** Plain statements about what the events have in common (only with two or more events). */
  eventPattern: string[];
  findings: Finding[];
  headline: string;
}

const de = (v: number, digits = 0) => v.toFixed(digits).replace('.', ',');
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);
const dur = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`);

/** Per-sensor time series with "value at time t" lookup. */
class Series {
  private readonly t = new Map<string, number[]>();
  private readonly v = new Map<string, number[]>();

  constructor(samples: readonly Sample[]) {
    for (const s of samples) {
      let ts = this.t.get(s.sensorId);
      if (!ts) {
        ts = [];
        this.t.set(s.sensorId, ts);
        this.v.set(s.sensorId, []);
      }
      ts.push(s.t);
      this.v.get(s.sensorId)!.push(s.value);
    }
  }

  at(id: string, time: number, tolMs = 3000): number | undefined {
    const ts = this.t.get(id);
    if (!ts) return undefined;
    let lo = 0;
    let hi = ts.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ts[mid] <= time) {
        best = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return best >= 0 && time - ts[best] <= tolMs ? this.v.get(id)![best] : undefined;
  }

  samplesOf(id: string): { t: number[]; v: number[] } | undefined {
    const t = this.t.get(id);
    return t ? { t, v: this.v.get(id)! } : undefined;
  }
}

export function evaluateTrip(input: {
  samples: readonly Sample[];
  events: readonly CutEvent[];
  meta: ReadonlyMap<string, SensorMeta>;
  startedAt: number;
  endedAt: number;
  endedBy: 'user' | 'lost';
  sourceLabel: string;
}): TripEvaluation {
  const samples = [...input.samples].sort((a, b) => a.t - b.t);
  const series = new Series(samples);
  const durationS = Math.max(0, (input.endedAt - input.startedAt) / 1000);

  // ---- per sensor ----
  const stats: TripSensorStats[] = [];
  const order: string[] = [];
  for (const s of samples) if (!order.includes(s.sensorId)) order.push(s.sensorId);
  for (const id of order) {
    const { t, v } = series.samplesOf(id)!;
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    for (const x of v) {
      min = Math.min(min, x);
      max = Math.max(max, x);
      sum += x;
    }
    let maxGap = 0;
    for (let i = 1; i < t.length; i++) maxGap = Math.max(maxGap, t[i] - t[i - 1]);
    const m = input.meta.get(id);
    stats.push({
      id,
      name: m?.name ?? id,
      unit: m?.unit ?? '',
      n: v.length,
      min,
      max,
      mean: sum / v.length,
      outOfRange: samples.filter((x) => x.sensorId === id && x.outOfRange).length,
      maxGapS: maxGap / 1000,
    });
  }
  const stat = (id: string) => stats.find((x) => x.id === id);

  const conditions = conditionsAtStart(samples);
  const peaks = {
    rpm: stat('rpm')?.max,
    boost: stat('boost')?.max,
    speed: stat('speed')?.max,
    coolant: stat('coolant')?.max,
    oil: stat('oil_temp')?.max,
    intake: stat('iat')?.max,
  };

  // ---- warm-up ----
  let warmAtS: number | null = null;
  const cool = series.samplesOf('coolant');
  if (cool) {
    const i = cool.v.findIndex((x) => x >= THRESHOLDS.warmCoolant);
    if (i >= 0) warmAtS = Math.max(0, (cool.t[i] - input.startedAt) / 1000);
  }

  // ---- pulls and events ----
  const pulls = detectPulls(samples);
  const events: EventContext[] = input.events.map((event) => {
    const at: EventContext['at'] = {};
    for (const id of ['rpm', 'throttle', 'map', 'boost', 'coolant', 'speed', 'oil_temp'] as const) {
      const v = series.at(id, event.triggerT);
      if (v !== undefined) at[id] = v;
    }
    const pi = pulls.findIndex((p) => event.triggerT >= p.start && event.triggerT <= p.end);
    return { event, at, pullIndex: pi >= 0 ? pi : null };
  });
  const eventPattern = patternOf(events.filter((e) => e.event.rule === 'power_cut'));

  // ---- observations ----
  const findings: Finding[] = [];
  if (samples.length === 0) {
    findings.push({ level: 'info', text: 'Es wurden keine Werte aufgezeichnet.' });
  } else {
    if (durationS < 60)
      findings.push({ level: 'info', text: `Sehr kurze Aufzeichnung (${dur(durationS)}). Für Aussagen zum Fahrverhalten fehlt die Fahrt.` });
    if (!stat('rpm')) findings.push({ level: 'info', text: 'Die Drehzahl wurde nicht aufgezeichnet. Ohne sie lassen sich keine Volllast-Züge erkennen.' });

    const ltft = stat('ltft');
    if (ltft && Math.abs(ltft.mean) >= THRESHOLDS.trimWarn) {
      findings.push({
        level: 'warn',
        text: `Langzeit-Kraftstoffkorrektur im Mittel ${de(ltft.mean, 1)} %${ltft.mean > 0 ? ': das Steuergerät gibt dauerhaft Kraftstoff dazu (Gemisch eher mager)' : ': das Steuergerät nimmt dauerhaft Kraftstoff weg (Gemisch eher fett)'}. Die App nennt keine Ursache.`,
      });
    }
    const stft = stat('stft');
    if (stft && Math.max(Math.abs(stft.min), Math.abs(stft.max)) >= 15) {
      findings.push({
        level: 'info',
        text: `Kurzzeit-Kraftstoffkorrektur zwischen ${de(stft.min, 1)} % und ${de(stft.max, 1)} %: zeitweise starke Ausschläge.`,
      });
    }

    // Voltage only while the engine ran.
    const bat = series.samplesOf('battery');
    if (bat) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 0; i < bat.t.length; i++) {
        const rpm = series.at('rpm', bat.t[i]);
        if (rpm === undefined || rpm <= 500) continue;
        lo = Math.min(lo, bat.v[i]);
        hi = Math.max(hi, bat.v[i]);
      }
      if (lo < THRESHOLDS.voltageLow || hi > THRESHOLDS.voltageHigh) {
        findings.push({
          level: 'warn',
          text: `Spannung am Steuergerät bei laufendem Motor zwischen ${de(lo, 1)} V und ${de(hi, 1)} V (üblich 13 bis 15 V).`,
        });
      }
    }

    if (peaks.coolant !== undefined && peaks.coolant >= DEFAULT_LIMITS.coolantWarn)
      findings.push({ level: 'warn', text: `Kühlmittel erreichte ${de(peaks.coolant)} °C (Warnschwelle der App ${DEFAULT_LIMITS.coolantWarn} °C, kein Toyota-Wert).` });
    if (peaks.oil !== undefined && peaks.oil >= DEFAULT_LIMITS.oilWarn)
      findings.push({ level: 'warn', text: `Öltemperatur erreichte ${de(peaks.oil)} °C (Warnschwelle der App ${DEFAULT_LIMITS.oilWarn} °C, kein Toyota-Wert).` });

    for (const s of stats) {
      if (s.outOfRange > 0)
        findings.push({ level: 'info', text: `${s.name}: ${s.outOfRange} von ${s.n} Werten lagen außerhalb des plausiblen Bereichs des Katalogs.` });
    }
    const rpmStat = stat('rpm');
    if (rpmStat && rpmStat.maxGapS > 5)
      findings.push({ level: 'info', text: `Drehzahl-Daten haben eine Lücke von ${de(rpmStat.maxGapS, 1)} s. Der Adapter hat in der Zeit nicht geantwortet.` });
    if (input.endedBy === 'lost')
      findings.push({ level: 'warn', text: 'Die Verbindung zum Adapter ist abgebrochen. Die Auswertung enthält alles bis dahin.' });
  }

  const cuts = events.filter((e) => e.event.rule === 'power_cut').length;
  const headline =
    samples.length === 0
      ? 'Keine Daten aufgezeichnet.'
      : cuts > 0
        ? `${cuts} Leistungseinbruch-Ereignis${cuts === 1 ? '' : 'se'} erkannt, ${pulls.length} Volllast-Zug${pulls.length === 1 ? '' : 'züge'}.`
        : pulls.length > 0
          ? `Kein Leistungseinbruch erkannt, ${pulls.length} Volllast-Zug${pulls.length === 1 ? '' : 'züge'} aufgezeichnet.`
          : 'Kein Leistungseinbruch erkannt, kein Volllast-Zug in dieser Fahrt.';

  return {
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    durationS,
    sampleCount: samples.length,
    sourceLabel: input.sourceLabel,
    endedBy: input.endedBy,
    conditions,
    stats,
    peaks,
    warmAtS,
    pulls,
    events,
    eventPattern,
    findings,
    headline,
  };
}

/** What several events have in common. Needs two or more; says nothing about causes. */
function patternOf(list: EventContext[]): string[] {
  if (list.length < 2) return [];
  const out: string[] = [];
  const range = (pick: (e: EventContext) => number | undefined) => {
    const v = list.map(pick).filter((x): x is number => x !== undefined);
    return v.length === list.length ? { lo: Math.min(...v), hi: Math.max(...v) } : null;
  };
  const rpm = range((e) => e.at.rpm);
  if (rpm) out.push(`Drehzahl bei den Ereignissen: ${de(rpm.lo)} bis ${de(rpm.hi)} U/min.`);
  const cool = range((e) => e.at.coolant);
  if (cool) {
    const state = cool.hi < THRESHOLDS.warmCoolant ? ' (alle bei kaltem Motor)' : cool.lo >= THRESHOLDS.warmCoolant ? ' (alle bei warmem Motor)' : '';
    out.push(`Kühlmittel bei den Ereignissen: ${de(cool.lo)} bis ${de(cool.hi)} °C${state}.`);
  }
  const thr = range((e) => e.at.throttle);
  if (thr) out.push(`Gaspedal/Drosselklappe: ${de(thr.lo)} bis ${de(thr.hi)} %.`);
  const inPull = list.filter((e) => e.pullIndex !== null).length;
  out.push(`${inPull} von ${list.length} Ereignissen lagen innerhalb eines erkannten Volllast-Zugs.`);
  return out;
}

// ---------------------------------------------------------------------------
// Text export
// ---------------------------------------------------------------------------

const ENDED = { user: 'Von dir beendet', lost: 'Verbindung abgebrochen' } as const;

export function tripToMarkdown(ev: TripEvaluation, opts: { createdAt?: Date; vehicle?: string; notes?: string } = {}): string {
  const out: string[] = [];
  const day = (opts.createdAt ?? new Date(ev.startedAt)).toISOString().slice(0, 10).split('-').reverse().join('.');
  out.push(`# Fahrt-Auswertung ${opts.vehicle ?? 'Toyota GR Yaris'}`, '', `${day}, erstellt mit GR Yaris Scope. Nur Lesezugriff über den Standard-OBD-Zugang.`, '');
  out.push(`**${ev.headline}**`, '');
  if (opts.notes?.trim()) out.push('## Beschreibung', '', opts.notes.trim(), '');

  out.push('## Überblick', '');
  out.push(`- Dauer: ${dur(ev.durationS)} (${clock(ev.startedAt)} bis ${clock(ev.endedAt)} UTC)`);
  out.push(`- Quelle: ${ev.sourceLabel}, ${ENDED[ev.endedBy]}`);
  out.push(`- Aufgezeichnete Werte: ${ev.sampleCount}`);
  const c = ev.conditions;
  if (c.coolantC !== undefined) out.push(`- Kühlmittel beim Start: ${de(c.coolantC)} °C`);
  if (c.oilC !== undefined) out.push(`- Öltemperatur beim Start: ${de(c.oilC)} °C`);
  if (c.intakeC !== undefined) out.push(`- Ansaugluft beim Start: ${de(c.intakeC)} °C`);
  if (ev.warmAtS !== null) out.push(`- Kühlmittel ${THRESHOLDS.warmCoolant} °C erreicht nach ${dur(ev.warmAtS)}`);
  const p = ev.peaks;
  const peaks: string[] = [];
  if (p.rpm !== undefined) peaks.push(`${de(p.rpm)} U/min`);
  if (p.boost !== undefined) peaks.push(`${de(p.boost, 2)} bar Ladedruck (relativ)`);
  if (p.speed !== undefined) peaks.push(`${de(p.speed)} km/h`);
  if (peaks.length) out.push(`- Spitzenwerte: ${peaks.join(', ')}`);
  out.push('');

  out.push('## Auffälligkeiten', '');
  if (ev.findings.length === 0) out.push('Nichts Auffälliges in den aufgezeichneten Werten (nach den Startschwellen der App).', '');
  else out.push(...ev.findings.map((f) => `- ${f.level === 'warn' ? '**Achtung:** ' : ''}${f.text}`), '');

  out.push('## Ereignisse', '');
  if (ev.events.length === 0) out.push('Keine Ereignisse aufgezeichnet.', '');
  else {
    out.push('| Zeit (UTC) | Ereignis | Drehzahl | Gas | Kühlmittel | Beobachtung |', '| --- | --- | --- | --- | --- | --- |');
    for (const e of ev.events) {
      const a = e.at;
      out.push(
        `| ${clock(e.event.triggerT)} | ${e.event.label} | ${a.rpm !== undefined ? de(a.rpm) + ' U/min' : 'n/a'} | ${a.throttle !== undefined ? de(a.throttle) + ' %' : 'n/a'} | ${a.coolant !== undefined ? de(a.coolant) + ' °C' : 'n/a'} | ${e.event.detail} |`,
      );
    }
    out.push('');
    if (ev.eventPattern.length) out.push(...ev.eventPattern.map((x) => `- ${x}`), '');
  }

  out.push('## Volllast-Züge', '');
  if (ev.pulls.length === 0) out.push('Keine Volllast-Züge erkannt.', '');
  else {
    out.push('| Start (UTC) | Dauer | Max. Drehzahl | Anstieg | Stärkster Abfall | Größter Saugrohrdruck-Einbruch |', '| --- | --- | --- | --- | --- | --- |');
    for (const x of ev.pulls) {
      out.push(
        `| ${clock(x.start)} | ${de(x.durationS, 1)} s | ${de(x.rpmMax)} U/min | ${de(x.rpmRisePerS)} U/min/s | ${de(x.rpmRateMin)} U/min/s | ${x.maxMapDropKpa === null ? 'n/a' : de(x.maxMapDropKpa) + ' kPa'} |`,
      );
    }
    out.push('');
  }

  out.push('## Werte der Fahrt', '', '| Wert | Min | Mittel | Max | Anzahl |', '| --- | --- | --- | --- | --- |');
  for (const s of ev.stats) {
    const d = s.max - s.min < 10 ? 2 : s.max - s.min < 100 ? 1 : 0;
    out.push(`| ${s.name} (${s.unit}) | ${de(s.min, d)} | ${de(s.mean, d)} | ${de(s.max, d)} | ${s.n} |`);
  }
  out.push('', 'Schwellen der Auffälligkeiten sind Startwerte der App, keine Toyota-Angaben. Das ist keine Diagnose.', '');
  return out.join('\n');
}
