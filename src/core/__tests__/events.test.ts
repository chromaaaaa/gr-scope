import { describe, expect, it } from 'vitest';
import { EventDetector, type CutEvent } from '../events';
import type { Sample } from '../session';

const s = (t: number, sensorId: string, value: number): Sample => ({ t, sensorId, value, outOfRange: false });

/** Feed a scripted drive: every 100 ms one set of values from `fn`. */
function drive(
  det: EventDetector,
  fromMs: number,
  toMs: number,
  fn: (t: number) => { rpm: number; throttle: number; map: number; maf: number },
) {
  for (let t = fromMs; t <= toMs; t += 100) {
    const v = fn(t);
    det.feed(s(t, 'rpm', v.rpm));
    det.feed(s(t, 'throttle', v.throttle));
    det.feed(s(t, 'map', v.map));
    det.feed(s(t, 'maf', v.maf));
  }
}

describe('EventDetector', () => {
  it('captures seconds before and after a boost collapse at full throttle', () => {
    const events: CutEvent[] = [];
    const det = new EventDetector((e) => events.push(e));
    // 0-20 s: steady pull, 140 kPa; at 20 s the manifold pressure falls to 95 kPa within 0.5 s
    drive(det, 0, 30_000, (t) => ({
      rpm: 4900,
      throttle: 95,
      map: t < 20_000 ? 140 : t < 20_500 ? 140 - ((t - 20_000) / 500) * 45 : 95,
      maf: 60,
    }));

    expect(events).toHaveLength(1);
    const e = events[0];
    expect(e.rule).toBe('power_cut');
    expect(e.label).toMatch(/Ladedruck/);
    expect(e.detail).toMatch(/Saugrohrdruck −\d+ kPa/);
    expect(e.detail).toMatch(/4\.?900 U\/min|4900 U\/min/);
    // roughly 10 s before and 5 s after the trigger
    const first = Math.min(...e.samples.map((x) => x.t));
    const last = Math.max(...e.samples.map((x) => x.t));
    expect(e.triggerT - first).toBeGreaterThanOrEqual(9_000);
    expect(last - e.triggerT).toBeGreaterThanOrEqual(4_900);
    // samples are in time order
    for (let i = 1; i < e.samples.length; i++) expect(e.samples[i].t).toBeGreaterThanOrEqual(e.samples[i - 1].t);
  });

  it('does not fire on a normal lift-off (throttle closes first)', () => {
    const events: CutEvent[] = [];
    const det = new EventDetector((e) => events.push(e));
    drive(det, 0, 20_000, (t) => ({
      rpm: 5000,
      throttle: t < 10_000 ? 95 : 5,
      map: t < 10_000 ? 140 : 40,
      maf: t < 10_000 ? 60 : 10,
    }));
    det.flush();
    expect(events).toHaveLength(0);
  });

  it('does not fire at low revs', () => {
    const events: CutEvent[] = [];
    const det = new EventDetector((e) => events.push(e));
    drive(det, 0, 20_000, (t) => ({ rpm: 1800, throttle: 90, map: t < 10_000 ? 130 : 80, maf: 40 }));
    det.flush();
    expect(events).toHaveLength(0);
  });

  it('detects an air-mass collapse even when boost looks normal', () => {
    const events: CutEvent[] = [];
    const det = new EventDetector((e) => events.push(e));
    drive(det, 0, 20_000, (t) => ({ rpm: 4800, throttle: 90, map: 130, maf: t < 10_000 ? 80 : 40 }));
    det.flush();
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events[0].label).toMatch(/Luftmassen/);
  });

  it('respects the cooldown: one cut, one event', () => {
    const events: CutEvent[] = [];
    const det = new EventDetector((e) => events.push(e));
    // pressure oscillates between 140 and 90 kPa every 1 s for 4 s
    drive(det, 0, 20_000, (t) => ({
      rpm: 5000,
      throttle: 95,
      map: t > 10_000 && t < 14_000 && Math.floor(t / 1000) % 2 === 0 ? 90 : 140,
      maf: 60,
    }));
    det.flush();
    expect(events).toHaveLength(1);
  });

  it('records manual markers and flushes open events', () => {
    const events: CutEvent[] = [];
    const det = new EventDetector((e) => events.push(e));
    drive(det, 0, 12_000, () => ({ rpm: 3000, throttle: 50, map: 110, maf: 30 }));
    det.mark(12_000);
    drive(det, 12_100, 13_000, () => ({ rpm: 3000, throttle: 50, map: 110, maf: 30 }));
    expect(events).toHaveLength(0); // still collecting the after-part
    det.flush();
    expect(events).toHaveLength(1);
    expect(events[0].rule).toBe('manual');
    expect(events[0].samples.length).toBeGreaterThan(100);
  });
});
