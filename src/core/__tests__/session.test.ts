import { describe, expect, it } from 'vitest';
import { STANDARD_SENSORS } from '../catalog';
import { ElmClient, type Transport } from '../elm327';
import { Recorder } from '../recorder';
import { SimulatedElm } from './support/simulator';
import { Session, type Sample } from '../session';
import { BUILTIN_PROFILES } from '../scheduler';
import { GR_YARIS_SENSORS } from '../toyota';
import { summarizeWindow } from '../summary';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Session + simulator', () => {
  it('discovers supported sensors and streams decoded samples incl. boost', async () => {
    const sim = new SimulatedElm({ latencyMs: 1 });
    const session = new Session(new ElmClient(sim), STANDARD_SENSORS);
    const samples: Sample[] = [];
    session.onSample((s) => samples.push(s));

    await session.start([
      { sensorId: 'rpm', hz: 10 },
      { sensorId: 'map', hz: 10 },
      { sensorId: 'baro', hz: 1 },
      { sensorId: 'coolant', hz: 2 },
      { sensorId: 'ambient', hz: 1 }, // the simulated car does not support this PID
    ]);
    await wait(600);
    await session.stop();

    expect(session.supportedIds.has('rpm')).toBe(true);
    expect(session.supportedIds.has('ambient')).toBe(false);
    expect(session.activeSensorIds).not.toContain('ambient');

    const ids = new Set(samples.map((s) => s.sensorId));
    expect(ids).toContain('rpm');
    expect(ids).toContain('map');
    expect(ids).toContain('coolant');
    expect(ids).toContain('boost');

    const boost = samples.find((s) => s.sensorId === 'boost')!;
    expect(boost.derived).toBe(true);
    expect(boost.value).toBeGreaterThan(-1);
    expect(boost.value).toBeLessThan(2);
    expect(session.status.state).toBe('stopped');
  });

  it('the default profile logs boost and many sensors, not just a handful', async () => {
    const sim = new SimulatedElm({ latencyMs: 1 });
    const session = new Session(new ElmClient(sim), STANDARD_SENSORS);
    const samples: Sample[] = [];
    session.onSample((s) => samples.push(s));
    expect(BUILTIN_PROFILES[0].id).toBe('all');
    await session.start(BUILTIN_PROFILES[0].entries);
    await wait(1500);
    await session.stop();
    const ids = new Set(samples.map((s) => s.sensorId));
    expect(ids.has('boost')).toBe(true);
    expect(ids.has('rpm')).toBe(true);
    expect(ids.size).toBeGreaterThanOrEqual(8);
  });

  it('only ever sends read requests to the adapter', async () => {
    const sim = new SimulatedElm({ latencyMs: 0 });
    const session = new Session(new ElmClient(sim), STANDARD_SENSORS);
    await session.start([{ sensorId: 'rpm', hz: 10 }, { sensorId: 'oil_temp', hz: 5 }]);
    await wait(150);
    await session.stop();

    const allowed = /^(AT[A-Z0-9@]*|01(?:[0-9A-F]{2}){1,6}1?)$/;
    for (const line of sim.received) expect(line.replace(/\s+/g, ''), line).toMatch(allowed);
    expect(sim.received.some((l) => l.startsWith('04'))).toBe(false);
  });

  it('switches profile on the fly', async () => {
    const sim = new SimulatedElm({ latencyMs: 0 });
    const session = new Session(new ElmClient(sim), STANDARD_SENSORS);
    const seen: string[] = [];
    session.onSample((s) => seen.push(s.sensorId));
    await session.start([{ sensorId: 'rpm', hz: 10 }]);
    await wait(100);
    const dropped = session.setProfile([{ sensorId: 'coolant', hz: 10 }, { sensorId: 'nope', hz: 1 }]);
    await wait(30); // let a request that was already in flight finish
    const mark = seen.length;
    await wait(150);
    await session.stop();
    expect(dropped.map((d) => d.sensorId)).toEqual(['nope']);
    expect(seen.slice(mark).every((id) => id === 'coolant')).toBe(true);
    expect(seen.slice(mark).length).toBeGreaterThan(0);
  });

  it('goes to an error state when the adapter disappears', async () => {
    const sim = new SimulatedElm({ latencyMs: 0 });
    let mute = false;
    const flaky: Transport = {
      open: () => sim.open(),
      close: () => sim.close(),
      setDataHandler: (h) => sim.setDataHandler(h),
      write: (d) => (mute ? Promise.resolve() : sim.write(d)),
    };
    const session = new Session(new ElmClient(flaky, { defaultTimeoutMs: 20 }), STANDARD_SENSORS);
    await session.start([{ sensorId: 'rpm', hz: 10 }]);
    await wait(50);
    mute = true;
    await wait(1200);
    expect(session.status.state).toBe('error');
    await session.stop();
  });

  it('parks a manufacturer sensor whose answer is too short instead of failing the session', async () => {
    const sim = new SimulatedElm({ latencyMs: 0 });
    let handler: (c: string) => void = () => undefined;
    const t: Transport = {
      open: () => sim.open(),
      close: () => sim.close(),
      setDataHandler: (h) => {
        handler = h;
        sim.setDataHandler(h);
      },
      write: (d) => {
        if (d.startsWith('221F6D')) {
          handler('621F6D01\r\r>'); // one data byte, the definition wants two
          return Promise.resolve();
        }
        return sim.write(d);
      },
    };
    const session = new Session(new ElmClient(t), [...STANDARD_SENSORS, ...GR_YARIS_SENSORS]);
    const ids = new Set<string>();
    session.onSample((s: Sample) => ids.add(s.sensorId));
    await session.start([
      { sensorId: 'rpm', hz: 10 },
      { sensorId: 'gr_raw_1f6d', hz: 10 },
    ]);
    await wait(400);
    expect(session.status.state).toBe('running');
    expect(ids.has('rpm')).toBe(true);
    expect(ids.has('gr_raw_1f6d')).toBe(false);
    expect(sim.received.some((l) => l.startsWith('ATSH700'))).toBe(true);
    await session.stop();
  });
});

describe('Recorder', () => {
  const meta = new Map(STANDARD_SENSORS.map((s) => [s.id, s]));
  const samples: Sample[] = [
    { t: 1000, sensorId: 'rpm', value: 900, outOfRange: false },
    { t: 1050, sensorId: 'coolant', value: 85.5, outOfRange: false },
    { t: 1250, sensorId: 'rpm', value: 1500.123456, outOfRange: false },
    { t: 1900, sensorId: 'coolant', value: 140, outOfRange: true },
  ];

  it('writes a long-format CSV relative to the first sample', () => {
    const r = new Recorder();
    samples.forEach((s) => r.add(s));
    const lines = r.toLongCsv(meta).trim().split('\n');
    expect(lines[0]).toBe('time_ms,sensor_id,name,value,unit,out_of_range');
    expect(lines[1]).toBe('0,rpm,Drehzahl,900,U/min,0');
    expect(lines[3]).toBe('250,rpm,Drehzahl,1500.123,U/min,0');
    expect(lines[4].endsWith(',1')).toBe(true);
  });

  it('writes a wide CSV with carried-forward values', () => {
    const r = new Recorder();
    samples.forEach((s) => r.add(s));
    const lines = r.toWideCsv(meta, 500).trim().split('\n');
    expect(lines[0]).toBe('time_s,Drehzahl (U/min),Kühlmitteltemperatur (°C)');
    expect(lines[1]).toBe('0,1500.123,85.5'); // bucket 0 holds both rpm samples, last wins
    expect(lines[2]).toBe('0.5,1500.123,140'); // last sample is 900 ms after start => bucket 1
  });

  it('escapes CSV special characters', () => {
    const r = new Recorder();
    r.add({ t: 0, sensorId: 'x', value: 1, outOfRange: false });
    const csv = r.toLongCsv(new Map([['x', { id: 'x', name: 'Wert "A", neu', unit: '%' }]]));
    expect(csv).toContain('"Wert ""A"", neu"');
  });
});

describe('window summary', () => {
  it('computes min/max/mean/last and trend', () => {
    const samples: Sample[] = [];
    for (let i = 0; i < 10; i++) {
      samples.push({ t: i * 6000, sensorId: 'coolant', value: 80 + i, outOfRange: false }); // +1 °C per 6 s
    }
    const [s] = summarizeWindow(samples, 0, 60_000);
    expect(s).toMatchObject({ sensorId: 'coolant', n: 10, min: 80, max: 89, last: 89 });
    expect(s.mean).toBeCloseTo(84.5, 5);
    expect(s.slopePerMin).toBeCloseTo(10, 5);
  });

  it('ignores samples outside the window', () => {
    const out = summarizeWindow(
      [
        { t: 0, sensorId: 'a', value: 1, outOfRange: false },
        { t: 5000, sensorId: 'a', value: 9, outOfRange: false },
      ],
      1000,
      6000,
    );
    expect(out[0].n).toBe(1);
    expect(out[0].last).toBe(9);
  });
});
