import { describe, expect, it } from 'vitest';
import { STANDARD_SENSORS, decodeValue } from '../catalog';
import { ElmClient, type Transport } from '../elm327';
import { checkCommand } from '../safety';
import { BUILTIN_PROFILES, fillWithSupported } from '../scheduler';
import { Session, type Sample } from '../session';
import { GR_YARIS_SENSORS } from '../toyota';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = (n: number, bytes: number) => n.toString(16).toUpperCase().padStart(bytes * 2, '0');

/** Support bitmap for the range after `base`: bit 1 (MSB) is PID base+1. */
function bitmap(base: number, pids: number[]): string {
  let v = 0;
  for (const p of pids) if (p > base && p <= base + 32) v += 2 ** (32 - (p - base));
  return hex(v, 4);
}

/** A tiny car that supports a handful of PIDs, including PID 70 (boost) and 49 (pedal). */
function fakeCar(answers: Record<string, string>, opts: { multi?: boolean; log?: string[] } = {}): Transport {
  const supported = [0x04, 0x05, 0x0b, 0x0c, 0x0d, 0x11, 0x20, 0x33, 0x40, 0x49, 0x60, 0x70];
  let handler: (c: string) => void = () => undefined;
  return {
    open: async () => undefined,
    close: async () => undefined,
    setDataHandler: (h) => {
      handler = h;
    },
    write: async (d) => {
      const cmd = d.replace(/\r/g, '').toUpperCase();
      opts.log?.push(cmd);
      let body = 'OK';
      if (cmd.startsWith('ATZ')) body = 'ELM327 v1.5';
      else if (!cmd.startsWith('AT')) {
        const pid = cmd.slice(0, 4);
        if (['0100', '0120', '0140', '0160'].includes(pid)) {
          const base = parseInt(pid.slice(2), 16);
          body = `41${pid.slice(2)}${bitmap(base, supported)}`;
        } else if (cmd.length > 5 && opts.multi) {
          // combined request: "01" + PIDs (+ response-count digit); answer with every known PID in order
          const list = cmd.slice(2).replace(/1$/, cmd.length % 2 === 1 ? '' : '1').match(/.{2}/g) ?? [];
          const parts = list.map((p) => (answers['01' + p] ? p + answers['01' + p] : '')).join('');
          body = parts ? `41${parts}` : 'NO DATA';
        } else if (cmd.length > 5) body = answers[pid] ? `41${pid.slice(2)}${answers[pid]}` : 'NO DATA'; // no multi support: first PID only
        else if (answers[pid]) body = `41${pid.slice(2)}${answers[pid]}`;
        else body = 'NO DATA';
      }
      handler(`${body}\r\r>`);
    },
  };
}

describe('full standard catalog', () => {
  it('has unique ids and only sends requests the safety gate accepts', () => {
    const ids = [...STANDARD_SENSORS, ...GR_YARIS_SENSORS].map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(STANDARD_SENSORS.length).toBeGreaterThan(60);
    for (const s of STANDARD_SENSORS) expect(checkCommand(s.request).ok, s.id).toBe(true);
  });

  it('decodes the J1979 formulas', () => {
    const by = (id: string) => STANDARD_SENSORS.find((s) => s.id === id)!;
    expect(decodeValue(by('lam_b1s1').decode, [0x80, 0x00])).toBeCloseTo(1.0, 5); // lambda 1.000
    expect(decodeValue(by('cat_b1s1').decode, [0x0f, 0xa0])).toBeCloseTo(360, 5); // 4000/10 - 40
    expect(decodeValue(by('torque_actual').decode, [0x7d])).toBe(0);
    expect(decodeValue(by('torque_actual').decode, [0xfa])).toBe(125);
    expect(decodeValue(by('evap_press').decode, [0xff, 0xfc])).toBe(-1); // signed, 0.25 Pa per bit
    expect(decodeValue(by('pedal_d').decode, [0xff])).toBeCloseTo(100, 5);
    expect(decodeValue(by('boost_act').decode, [0x03, 0x28, 0x00, 0x16, 0x80, 0, 0, 0, 0, 0])).toBeCloseTo(180, 5);
  });
});

describe('profile "Alles" reads everything the car reports', () => {
  it('fillWithSupported adds the missing supported standard sensors slowly and nothing else', () => {
    const supported = new Set(['rpm', 'pedal_d', 'cat_b1s1', 'gr_accel']);
    const out = fillWithSupported([{ sensorId: 'rpm', hz: 5 }], [...STANDARD_SENSORS, ...GR_YARIS_SENSORS], supported);
    expect(out.map((e) => e.sensorId).sort()).toEqual(['cat_b1s1', 'pedal_d', 'rpm']); // no manufacturer sensor
    expect(out.find((e) => e.sensorId === 'pedal_d')!.hz).toBeLessThan(1);
  });

  it('polls pedal and boost sensors that were not in the profile, and prefers the car boost sensor', async () => {
    const car = fakeCar({
      '010B': 'A0', // MAP 160 kPa
      '0133': '64', // baro 100 kPa
      '010C': '1AF8', // 1726 rpm
      '0149': 'FF', // pedal D 100 %
      '0170': '032800168000000000000000'.slice(0, 22), // boost actual 180 kPa
    });
    const session = new Session(new ElmClient(car), STANDARD_SENSORS);
    const seen = new Map<string, number>();
    session.onSample((s: Sample) => seen.set(s.sensorId, s.value));
    const profile = BUILTIN_PROFILES.find((p) => p.id === 'race')!;
    await session.start(profile.entries, true);
    await wait(700);
    await session.stop();
    expect(seen.get('pedal_d')).toBeCloseTo(100, 3); // not in the race profile, found by the fill
    expect(seen.get('boost_act')).toBeCloseTo(180, 3);
    expect(seen.get('boost')).toBeCloseTo(0.8, 3); // (180 - 100) / 100, not (160 - 100) / 100
    expect(seen.has('o2_b1s1')).toBe(false); // the car did not announce it
  });
});

describe('several values per request', () => {
  const answers = { '010B': 'A0', '0133': '64', '010C': '1AF8', '0111': '80', '010D': '32', '0105': '5A', '0149': 'FF' };
  const entries = [
    { sensorId: 'rpm', hz: 8 },
    { sensorId: 'map', hz: 8 },
    { sensorId: 'throttle', hz: 4 },
    { sensorId: 'speed', hz: 2 },
    { sensorId: 'coolant', hz: 1 },
    { sensorId: 'baro', hz: 1 },
  ];

  it('asks for six values at once, cuts the answer correctly and logs them at one timestamp', async () => {
    const log: string[] = [];
    const session = new Session(new ElmClient(fakeCar(answers, { multi: true, log })), STANDARD_SENSORS);
    const samples: Sample[] = [];
    session.onSample((s) => samples.push(s));
    await session.start(entries);
    await wait(300);
    await session.stop();
    expect(session.batchSize).toBe(6);
    const multi = log.filter((c) => /^01(?:[0-9A-F]{2}){2,6}1?$/.test(c));
    expect(multi.length).toBeGreaterThan(3);
    const first = (id: string) => samples.find((s) => s.sensorId === id)!;
    expect(first('rpm').value).toBe(1726); // 0x1AF8 / 4
    expect(first('map').value).toBe(160);
    expect(first('throttle').value).toBeCloseTo(50.2, 1);
    expect(first('speed').value).toBe(50);
    expect(first('coolant').value).toBe(50); // 0x5A - 40
    expect(first('baro').value).toBe(100);
    expect(first('rpm').t).toBe(first('map').t); // one answer, one moment
  });

  it('falls back to one value per request when the car answers combined requests with the first value only', async () => {
    const log: string[] = [];
    const session = new Session(new ElmClient(fakeCar(answers, { multi: false, log })), STANDARD_SENSORS);
    const seen = new Set<string>();
    session.onSample((s) => seen.add(s.sensorId));
    await session.start(entries);
    await wait(400);
    await session.stop();
    expect(session.batchSize).toBe(1);
    for (const id of ['rpm', 'map', 'throttle', 'speed', 'coolant', 'baro']) expect(seen.has(id), id).toBe(true);
    const afterProbe = log.slice(log.findIndex((c) => c.startsWith('ATSH')) + 8);
    expect(afterProbe.some((c) => /^01(?:[0-9A-F]{2}){2,}1?$/.test(c))).toBe(false);
  });

  it('never mixes values up when a length is wrong: the answer is cut at the first part it does not recognise', async () => {
    // The car answers rpm with one byte too few: the walk must stop instead of reading map from the wrong place.
    const car = fakeCar({ ...answers, '010C': '1A' }, { multi: true });
    const session = new Session(new ElmClient(car), STANDARD_SENSORS);
    const samples: Sample[] = [];
    session.onSample((s) => samples.push(s));
    await session.start(entries);
    await wait(300);
    await session.stop();
    const map = samples.filter((s) => s.sensorId === 'map').map((s) => s.value);
    for (const v of map) expect(v).toBe(160); // never a misread value
  });
});

describe('race mode pages and alerts', () => {
  const known = new Set([...STANDARD_SENSORS, ...GR_YARIS_SENSORS].map((s) => s.id).concat(['boost']));

  it('only show sensors that exist, and the race profile reads everything the pages need', async () => {
    const { RACE_PAGES } = await import('../race');
    const raceProfile = BUILTIN_PROFILES.find((p) => p.id === 'race')!.entries.map((e) => e.sensorId);
    for (const page of RACE_PAGES) {
      for (const id of [page.big, ...page.mids, ...page.smalls]) expect(known.has(id), `${page.id}: ${id}`).toBe(true);
    }
    const first = RACE_PAGES.slice(0, 2); // driving and cut-hunting pages must work with the race profile
    for (const page of first) {
      for (const id of [page.big, ...page.mids, ...page.smalls]) {
        expect(raceProfile.includes(id) || id === 'boost', `${page.id}: ${id}`).toBe(true);
      }
    }
  });

  it('raises a banner only for critical, present values', async () => {
    const { raceAlerts, DEFAULT_LIMITS, nextDim, DIM_STEPS } = await import('../race');
    expect(raceAlerts({ coolant: 90, oil_temp: 100 }, DEFAULT_LIMITS)).toEqual([]);
    expect(raceAlerts({ coolant: 106 }, DEFAULT_LIMITS)).toEqual([]); // warning level: colour only, no banner
    expect(raceAlerts({ coolant: 113, oil_temp: 150 }, DEFAULT_LIMITS).map((a) => a.id)).toEqual(['coolant', 'oil']);
    expect(raceAlerts({}, DEFAULT_LIMITS)).toEqual([]);
    expect([0, 1, 2].map(nextDim)).toEqual([1, 2, 0]);
    expect(DIM_STEPS[0]).toBe(0);
  });
});
