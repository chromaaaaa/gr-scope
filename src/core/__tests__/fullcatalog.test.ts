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
function fakeCar(answers: Record<string, string>): Transport {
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
      let body = 'OK';
      if (cmd.startsWith('ATZ')) body = 'ELM327 v1.5';
      else if (!cmd.startsWith('AT')) {
        const pid = cmd.slice(0, 4);
        if (['0100', '0120', '0140', '0160'].includes(pid)) {
          const base = parseInt(pid.slice(2), 16);
          body = `41${pid.slice(2)}${bitmap(base, supported)}`;
        } else if (answers[pid]) body = `41${pid.slice(2)}${answers[pid]}`;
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
