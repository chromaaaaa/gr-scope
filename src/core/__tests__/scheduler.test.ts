import { describe, expect, it } from 'vitest';
import { SENSOR_BY_ID, loadCustomSensors } from '../catalog';
import { BUILTIN_PROFILES, MAX_ACTIVE_SENSORS, Scheduler, sanitizeProfile } from '../scheduler';
import { GR_YARIS_SENSORS } from '../toyota';

/** Run the scheduler against a virtual bus that needs `serviceMs` per request. */
function simulate(entries: Array<{ sensorId: string; hz: number }>, serviceMs: number, seconds: number) {
  const s = new Scheduler();
  let now = 0;
  s.setProfile(entries, now);
  while (now < seconds * 1000) {
    const id = s.next(now);
    if (id === null) {
      now += s.nextDelay(now);
      continue;
    }
    const startedAt = now;
    now += serviceMs;
    s.markDone(id, now, startedAt);
  }
  return s.achievedRates(now);
}

describe('scheduler', () => {
  it('meets the target rates when the bus has capacity', () => {
    // demand 5 + 1 + 1 = 7 Hz, capacity 20 Hz
    const r = simulate(
      [
        { sensorId: 'a', hz: 5 },
        { sensorId: 'b', hz: 1 },
        { sensorId: 'c', hz: 1 },
      ],
      50,
      60,
    );
    expect(r.a).toBeGreaterThanOrEqual(4.9);
    expect(r.b).toBeGreaterThanOrEqual(0.95);
    expect(r.c).toBeGreaterThanOrEqual(0.95);
  });

  it('slows everything down proportionally when overloaded (nobody starves)', () => {
    // demand 6 + 3 + 1 = 10 Hz, capacity 5 Hz => everything at about half
    const r = simulate(
      [
        { sensorId: 'fast', hz: 6 },
        { sensorId: 'mid', hz: 3 },
        { sensorId: 'slow', hz: 1 },
      ],
      200,
      120,
    );
    for (const [id, target] of [['fast', 6], ['mid', 3], ['slow', 1]] as const) {
      expect(r[id] / target, id).toBeGreaterThan(0.48);
      expect(r[id] / target, id).toBeLessThan(0.52);
    }
  });

  it('does not poll faster than the target when the bus is idle (sparse profiles stay sparse)', () => {
    const r = simulate([{ sensorId: 'a', hz: 0.5 }, { sensorId: 'b', hz: 2 }], 10, 60);
    expect(r.a).toBeLessThan(0.6);
    expect(r.b).toBeLessThan(2.1);
  });

  it('queries every new sensor immediately', () => {
    const s = new Scheduler();
    s.setProfile([{ sensorId: 'a', hz: 0.1 }, { sensorId: 'b', hz: 10 }], 0);
    const first = s.next(0)!;
    s.markDone(first, 0);
    const second = s.next(1)!;
    expect(new Set([first, second])).toEqual(new Set(['a', 'b']));
  });

  it('backs off failing sensors', () => {
    const s = new Scheduler();
    s.setProfile([{ sensorId: 'a', hz: 5 }, { sensorId: 'b', hz: 1 }], 0);
    s.markFailed('a', 0, 10_000);
    for (let t = 0; t < 9000; t += 100) {
      const id = s.next(t);
      expect(id === null || id === 'b').toBe(true);
      if (id) s.markDone(id, t);
    }
    // after the back-off it is served again
    expect(s.next(10_500)).toBe('a');
  });

  it('keeps history when the profile changes', () => {
    const s = new Scheduler();
    s.setProfile([{ sensorId: 'a', hz: 1 }], 0);
    s.markDone('a', 500);
    s.setProfile([{ sensorId: 'a', hz: 0.5 }, { sensorId: 'b', hz: 1 }], 1000);
    expect(s.next(1001)).toBe('b'); // b never queried; a was queried 500 ms ago, interval is 2 s
  });
});

describe('profile sanitising (what the AI layer may ask for)', () => {
  it('drops unknown and unsupported sensors, clamps rates', () => {
    const { entries, dropped } = sanitizeProfile(
      [
        { sensorId: 'rpm', hz: 999 },
        { sensorId: 'launch_control_secret', hz: 1 },
        { sensorId: 'oil_temp', hz: 1 },
        { sensorId: 'map', hz: Number.NaN },
        { sensorId: 'speed', hz: -5 },
      ],
      SENSOR_BY_ID,
      new Set(['rpm', 'map', 'speed']),
    );
    expect(entries).toEqual([
      { sensorId: 'rpm', hz: 10 },
      { sensorId: 'speed', hz: 0.05 },
    ]);
    expect(dropped.map((d) => d.sensorId).sort()).toEqual(['launch_control_secret', 'map', 'oil_temp']);
  });

  it('caps the number of active sensors', () => {
    const many = [...SENSOR_BY_ID.keys()].map((id) => ({ sensorId: id, hz: 1 }));
    const { entries } = sanitizeProfile([...many, ...many], SENSOR_BY_ID);
    expect(entries.length).toBeLessThanOrEqual(MAX_ACTIVE_SENSORS);
  });

  it('only uses sensors that exist in the built-in profiles', () => {
    for (const p of BUILTIN_PROFILES) {
      const all = new Map([...SENSOR_BY_ID, ...GR_YARIS_SENSORS.map((x): [string, typeof x] => [x.id, x])]);
      const { dropped } = sanitizeProfile(p.entries, all);
      expect(dropped, p.id).toEqual([]);
    }
  });
});

describe('custom manufacturer sensors', () => {
  const decode = { offset: 0, length: 2, scale: 0.1, add: 0 };

  it('accepts read-only requests and marks them unverified by default', () => {
    const { accepted, errors } = loadCustomSensors({
      sensors: [{ id: 'my_value', request: '22 10 05', header: '7E0', decode }],
    });
    expect(errors).toEqual([]);
    expect(accepted[0]).toMatchObject({ id: 'my_value', request: '221005', source: 'manufacturer', verified: false });
  });

  it('rejects write/clear requests, bad ids, duplicates and bad decode', () => {
    const { accepted, errors } = loadCustomSensors({
      sensors: [
        { id: 'writer', request: '2EF19001', decode },
        { id: 'Bad-Id', request: '221005', decode },
        { id: 'rpm', request: '221005', decode },
        { id: 'zero_len', request: '221005', decode: { ...decode, length: 0 } },
        { id: 'bad_header', request: '221005', header: 'XYZ', decode },
        { id: 'fine', request: '221005', decode },
      ],
    });
    expect(accepted.map((s) => s.id)).toEqual(['fine']);
    expect(errors.length).toBe(5);
  });
});
