/**
 * Event capture.
 *
 * Keeps a rolling buffer of the last few seconds. When a rule fires (or the
 * user marks a moment), the seconds BEFORE and AFTER are saved as one event,
 * so the moment that matters is never missing from the recording.
 *
 * The built-in rule looks for what a sudden power cut looks like in standard
 * OBD data: with the throttle held open at higher revs, manifold pressure or
 * air mass collapses within about a second.
 */
import type { Sample } from './session';

export interface CutEvent {
  id: string;
  rule: 'power_cut' | 'manual';
  label: string;
  /** Epoch ms of the moment the rule fired / the user marked. */
  triggerT: number;
  /** Time-ordered samples: `preMs` before and `postMs` after the trigger. */
  samples: Sample[];
  /** One plain-language line about why it fired. */
  detail: string;
}

export interface DetectorOptions {
  preMs?: number;
  postMs?: number;
  /** Do not fire again within this time after an event. */
  cooldownMs?: number;
  /** Window in which the drop is measured. */
  windowMs?: number;
  /** Throttle must have stayed at least this open for the whole window (%). */
  throttleMin?: number;
  /** Ignore everything below this engine speed (rpm), if rpm is known. */
  rpmMin?: number;
  /** Manifold pressure drop that counts as a collapse (kPa). */
  mapDropKpa?: number;
  /** Air mass drop that counts as a collapse (fraction of the peak, 0..1). */
  mafDropRatio?: number;
  /** Air mass peak must exceed this to be judged (g/s). */
  mafMin?: number;
}

const DEFAULTS: Required<DetectorOptions> = {
  preMs: 10_000,
  postMs: 5_000,
  cooldownMs: 8_000,
  windowMs: 1_000,
  throttleMin: 60,
  rpmMin: 3_000,
  mapDropKpa: 25,
  mafDropRatio: 0.35,
  mafMin: 15,
};

const WATCHED = new Set(['map', 'maf', 'throttle']);
const de = (v: number, digits = 0) => v.toFixed(digits).replace('.', ',');

interface Pending {
  event: CutEvent;
  until: number;
}

export class EventDetector {
  private readonly o: Required<DetectorOptions>;
  private buffer: Sample[] = [];
  private recent = new Map<string, Sample[]>();
  private pending: Pending[] = [];
  private lastTrigger = -Infinity;
  private counter = 0;

  constructor(private readonly onEvent: (e: CutEvent) => void, options: DetectorOptions = {}) {
    this.o = { ...DEFAULTS, ...options };
  }

  feed(s: Sample): void {
    // Keep the rolling buffer.
    this.buffer.push(s);
    const cutoff = s.t - this.o.preMs;
    let drop = 0;
    while (drop < this.buffer.length && this.buffer[drop].t < cutoff) drop++;
    if (drop) this.buffer.splice(0, drop);

    // Short per-sensor history for the rules.
    let r = this.recent.get(s.sensorId);
    if (!r) this.recent.set(s.sensorId, (r = []));
    r.push(s);
    while (r.length > 1 && r[0].t < s.t - this.o.windowMs) r.shift();

    // Collect the "after" part of events that are already open.
    for (const p of this.pending) p.event.samples.push(s);
    const done = this.pending.filter((p) => s.t >= p.until);
    if (done.length) {
      this.pending = this.pending.filter((p) => s.t < p.until);
      for (const p of done) this.onEvent(p.event);
    }

    if (WATCHED.has(s.sensorId) && s.t - this.lastTrigger >= this.o.cooldownMs) this.evaluate(s);
  }

  /** Manual marker, for example a passenger tapping "just now". */
  mark(t: number, label = 'Manuell markiert'): void {
    this.open('manual', label, t, 'Vom Nutzer markiert.');
  }

  /** Finish all open events with what has been collected so far (end of a drive). */
  flush(): void {
    const open = this.pending;
    this.pending = [];
    for (const p of open) this.onEvent(p.event);
  }

  // -------------------------------------------------------------------------

  private evaluate(s: Sample): void {
    const thr = this.recent.get('throttle');
    if (!thr || thr.length === 0) return;
    const thrMin = Math.min(...thr.map((x) => x.value));
    if (thrMin < this.o.throttleMin) return; // pedal was lifted: a normal pressure drop

    const rpm = this.recent.get('rpm');
    if (rpm && rpm.length && rpm[rpm.length - 1].value < this.o.rpmMin) return;

    const rpmText = rpm && rpm.length ? ` bei ${de(rpm[rpm.length - 1].value)} U/min` : '';
    const where = `bei Drosselklappe mindestens ${de(thrMin)} %${rpmText}`;

    if (s.sensorId === 'map') {
      const series = this.recent.get('map')!;
      const peak = Math.max(...series.map((x) => x.value));
      const fall = peak - s.value;
      if (fall >= this.o.mapDropKpa) {
        const span = (s.t - series.find((x) => x.value === peak)!.t) / 1000;
        this.open(
          'power_cut',
          'Ladedruck-Einbruch bei Volllast',
          s.t,
          `Saugrohrdruck −${de(fall)} kPa in ${de(span, 1)} s ${where}.`,
        );
      }
    } else if (s.sensorId === 'maf') {
      const series = this.recent.get('maf')!;
      const peak = Math.max(...series.map((x) => x.value));
      if (peak >= this.o.mafMin && s.value <= peak * (1 - this.o.mafDropRatio)) {
        const pct = ((peak - s.value) / peak) * 100;
        this.open(
          'power_cut',
          'Luftmassen-Einbruch bei Volllast',
          s.t,
          `Luftmasse −${de(pct)} % (von ${de(peak, 1)} auf ${de(s.value, 1)} g/s) ${where}.`,
        );
      }
    }
  }

  private open(rule: CutEvent['rule'], label: string, t: number, detail: string): void {
    this.lastTrigger = t;
    const event: CutEvent = {
      id: `ev-${++this.counter}`,
      rule,
      label,
      triggerT: t,
      detail,
      samples: this.buffer.filter((x) => x.t >= t - this.o.preMs && x.t <= t),
    };
    this.pending.push({ event, until: t + this.o.postMs });
  }
}
