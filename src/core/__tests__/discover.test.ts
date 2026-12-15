import { describe, expect, it } from 'vitest';
import { correlateRaw } from '../correlate';
import { SCAN_RANGES, detectEcus, scanDids, sensorForDid, type FoundDid } from '../discover';
import { ElmClient, type Transport } from '../elm327';
import { Session, type Sample } from '../session';
import { STANDARD_SENSORS } from '../catalog';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A car with two ECUs. 7E0 knows 1059 (1 byte), 1074 (2 bytes), refuses 1F00 as busy; everything else is "out of range". */
function fakeEcus(log: string[] = []): Transport {
  let handler: (c: string) => void = () => undefined;
  let header = '7DF';
  return {
    open: async () => undefined,
    close: async () => undefined,
    setDataHandler: (h) => {
      handler = h;
    },
    write: async (d) => {
      const cmd = d.replace(/\r/g, '').toUpperCase();
      log.push(`${header}>${cmd}`);
      let body = 'OK';
      if (cmd.startsWith('ATZ')) body = 'ELM327 v1.5';
      else if (cmd.startsWith('ATSH')) header = cmd.slice(4);
      else if (!cmd.startsWith('AT') && cmd.startsWith('22')) {
        const did = cmd.slice(2, 6);
        if (header === '7E0' || header === '700') {
          if (did === '1059') body = '621059A5';
          else if (did === '1074') body = '6210740BB8';
          else if (did === '1F00') body = '7F2222';
          else if (did === 'F190') body = '62F19057'; // only to prove the ECU is there
          else body = '7F2231';
        } else body = 'NO DATA';
      } else if (cmd.startsWith('0100')) body = '4100BE3FA812'; // supports rpm, no further range
      else if (cmd.startsWith('010C')) body = '410C1AF8';
      else if (cmd.startsWith('01')) body = 'NO DATA';
      handler(`${body}\r\r>`);
    },
  };
}

describe('discovery', () => {
  it('finds the ECUs that answer and ignores silent addresses', async () => {
    const elm = new ElmClient(fakeEcus());
    await elm.connect();
    const ecus = await detectEcus(elm);
    expect(ecus.map((e) => e.header).sort()).toEqual(['700', '7E0']);
  });

  it('reads a data identifier and tells data, refusal and silence apart', async () => {
    const elm = new ElmClient(fakeEcus());
    await elm.connect();
    expect(await elm.probeDid('7E0', '1059')).toEqual({ kind: 'data', bytes: [0xa5] });
    expect(await elm.probeDid('7E0', '1074')).toEqual({ kind: 'data', bytes: [0x0b, 0xb8] });
    expect(await elm.probeDid('7E0', '1234')).toEqual({ kind: 'refused', nrc: 0x31 });
    expect(await elm.probeDid('7C0', '1059')).toEqual({ kind: 'none' });
  });

  it('scans a range, reports progress, and only sends read requests', async () => {
    const log: string[] = [];
    const elm = new ElmClient(fakeEcus(log));
    await elm.connect();
    const progress: number[] = [];
    const res = await scanDids(elm, { header: '7E0', range: SCAN_RANGES[0], onProgress: (d) => progress.push(d), sleep: async () => undefined });
    expect(res.total).toBe(512);
    expect(res.scanned).toBe(512);
    expect(res.found.map((f) => `${f.did}:${f.kind}`).sort()).toEqual(['1059:data', '1074:data', '1F00:busy']);
    expect(progress[progress.length - 1]).toBe(512);
    // Nothing but "22 + identifier" reads and harmless adapter settings left the app.
    for (const line of log.slice(log.findIndex((l) => l.includes('ATSP')) + 1)) {
      expect(line.split('>')[1], line).toMatch(/^(AT(ST|SH)[0-9A-F]+|22[0-9A-F]{4}1?)$/);
    }
  });

  it('can be stopped, and gives the adapter its normal timeout back', async () => {
    const log: string[] = [];
    const elm = new ElmClient(fakeEcus(log));
    await elm.connect();
    let n = 0;
    const res = await scanDids(elm, { header: '7E0', range: SCAN_RANGES[1], isStopped: () => ++n > 20, sleep: async () => undefined });
    expect(res.stopped).toBe(true);
    expect(res.scanned).toBeLessThan(25);
    expect(log[log.length - 1].endsWith('ATST32')).toBe(true);
  });

  it('turns a found identifier into a raw sensor the session can read', async () => {
    const f: FoundDid = { header: '7E0', did: '1074', kind: 'data', bytes: [0x0b, 0xb8] };
    const sensor = sensorForDid(f)!;
    expect(sensor.request).toBe('221074');
    expect(sensor.header).toBe('7E0');
    expect(sensorForDid({ ...f, kind: 'busy', bytes: [] })).toBeNull();

    const session = new Session(new ElmClient(fakeEcus()), STANDARD_SENSORS);
    const got: number[] = [];
    session.onSample((s: Sample) => {
      if (s.sensorId === sensor.id) got.push(s.value);
    });
    await session.start([{ sensorId: 'rpm', hz: 5 }]);
    session.registerSensors([sensor]);
    session.setProfile([{ sensorId: 'rpm', hz: 5 }, { sensorId: sensor.id, hz: 5 }]);
    await wait(400);
    await session.stop();
    expect(got.length).toBeGreaterThan(0);
    expect(got[0]).toBe(0x0bb8); // 3000
  });
});

describe('correlation of raw values with known sensors', () => {
  const samples: Sample[] = [];
  const push = (t: number, id: string, value: number) => samples.push({ t, sensorId: id, value, outOfRange: false });
  // 60 s of a drive: rpm goes up and down; raw A is rpm/4 in two bytes (high, low), raw B is constant, raw C is noise.
  for (let i = 0; i < 600; i++) {
    const t = i * 100;
    const rpm = 2500 + 1500 * Math.sin(i / 40);
    push(t, 'rpm', rpm);
    push(t, 'dx_700_1059', Math.round(rpm * 4)); // 2 bytes, 16-bit value = rpm * 4
    push(t, 'dx_700_1111', 77);
    push(t, 'dx_700_2222', ((i * 7919) % 101) + 3); // pseudo random, unrelated
    if (i % 10 === 0) push(t, 'speed', 30 + 20 * Math.cos(i / 9)); // another known value, unrelated to rpm here
  }
  const lengths = new Map([
    ['dx_700_1059', 2],
    ['dx_700_1111', 1],
    ['dx_700_2222', 1],
  ]);

  it('suggests the matching known sensor and a formula, flags constants, and stays quiet about noise', () => {
    const res = correlateRaw(samples, lengths, ['rpm', 'speed']);
    const hit = res.suggestions.find((s) => s.sensorId === 'dx_700_1059')!;
    expect(hit.refId).toBe('rpm');
    expect(hit.r).toBeGreaterThan(0.99);
    expect(hit.a).toBeCloseTo(0.25, 2); // rpm = raw / 4
    expect(hit.b).toBeCloseTo(0, 0);
    expect(res.constant).toEqual(['dx_700_1111']);
    expect(res.unmatched).toContain('dx_700_2222');
    expect(res.suggestions.some((s) => s.sensorId === 'dx_700_2222')).toBe(false);
  });

  it('says "too few readings" instead of guessing', () => {
    const res = correlateRaw(samples.slice(0, 40), lengths, ['rpm']);
    expect(res.suggestions).toEqual([]);
    expect(res.tooFew.length + res.constant.length + res.unmatched.length).toBe(3);
  });
});
