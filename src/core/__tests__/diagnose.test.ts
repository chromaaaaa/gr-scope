import { describe, expect, it } from 'vitest';
import {
  assessLive,
  decodeCalibrationIds,
  decodeDtcBytes,
  decodeVin,
  describeDtc,
  diagnosticsToMarkdown,
  formatDtc,
  parseMonitorStatus,
  readDiagnostics,
} from '../diagnose';
import { ElmClient } from '../elm327';
import { checkCommand } from '../safety';
import { Session } from '../session';
import { STANDARD_SENSORS } from '../catalog';
import { SimulatedElm } from './support/simulator';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('trouble codes', () => {
  it('formats SAE codes', () => {
    expect(formatDtc(0x01, 0x71)).toBe('P0171');
    expect(formatDtc(0x04, 0x20)).toBe('P0420');
    expect(formatDtc(0x41, 0x23)).toBe('C0123');
    expect(formatDtc(0x81, 0x00)).toBe('B0100');
    expect(formatDtc(0xc1, 0x00)).toBe('U0100');
    expect(formatDtc(0x20, 0x16)).toBe('P2016');
  });

  it('decodes answers with and without a count byte and skips padding', () => {
    expect(decodeDtcBytes([0x02, 0x01, 0x71, 0x04, 0x20])).toEqual(['P0171', 'P0420']);
    expect(decodeDtcBytes([0x01, 0x71, 0x04, 0x20])).toEqual(['P0171', 'P0420']);
    expect(decodeDtcBytes([0x00])).toEqual([]);
    expect(decodeDtcBytes([0x00, 0x00, 0x00])).toEqual([]);
  });

  it('describes only generic codes it knows', () => {
    expect(describeDtc('P0171')).toMatch(/mager/);
    expect(describeDtc('P1234')).toBeNull();
  });
});

describe('monitor status and vehicle info', () => {
  it('reads MIL, count and test completion', () => {
    // MIL on, 2 codes; misfire+fuel+components supported, fuel incomplete; catalyst, EVAP, O2 supported; EVAP incomplete
    const s = parseMonitorStatus([0x82, 0x27, 0x25, 0x04])!;
    expect(s.milOn).toBe(true);
    expect(s.dtcCount).toBe(2);
    expect(s.ignition).toBe('spark');
    const by = Object.fromEntries(s.monitors.map((m) => [m.id, m.complete]));
    expect(by.misfire).toBe(true);
    expect(by.components).toBe(true);
    expect(by.catalyst).toBe(true);
    expect(by.evap).toBe(false);
    expect(by.o2).toBe(true);
    expect(by.egr).toBeUndefined();
  });

  it('rejects a short answer', () => {
    expect(parseMonitorStatus([0, 1])).toBeNull();
  });

  it('decodes VIN and calibration ids from ASCII', () => {
    const vin = [0x01, ...[...'SIMULIERT00000001'].map((c) => c.charCodeAt(0))];
    expect(decodeVin(vin)).toBe('SIMULIERT00000001');
    expect(decodeVin([0x01, 0x41])).toBeNull();
    const cal = [0x02, ...[...'ABC123'].map((c) => c.charCodeAt(0)), ...new Array(10).fill(0), ...[...'XYZ'].map((c) => c.charCodeAt(0)), ...new Array(13).fill(0)];
    expect(decodeCalibrationIds(cal)).toEqual(['ABC123', 'XYZ']);
  });
});

describe('reading from the simulated car', () => {
  it('every request used is allowed by the read-only gate', () => {
    for (const c of ['0101', '03', '07', '0A', '0902', '0904']) expect(checkCommand(c).ok, c).toBe(true);
    for (const c of ['04', '14', '10', '2F']) expect(checkCommand(c).ok, c).toBe(false);
  });

  it('reads codes, monitors and the multi-frame VIN', async () => {
    const sim = new SimulatedElm({ latencyMs: 0, dtcs: { stored: ['P0420'], pending: ['P0171', 'P0301'] } });
    const elm = new ElmClient(sim);
    await elm.connect();
    const r = await readDiagnostics(elm, 0);
    expect(r.stored?.map((d) => d.code)).toEqual(['P0420']);
    expect(r.pending?.map((d) => d.code)).toEqual(['P0171', 'P0301']);
    expect(r.pending?.[0].description).toMatch(/mager/);
    expect(r.permanent).toBeNull(); // sim answers NO DATA: not supported
    expect(r.vin).toBe('SIMULIERT00000001');
    expect(r.status?.milOn).toBe(false);
    expect(r.status?.monitors.find((m) => m.id === 'evap')?.complete).toBe(false);
    expect(sim.received.every((l) => !/^(04|14|10|2E|2F|27|31)/.test(l))).toBe(true);
    await elm.close();
  });

  it('treats no answer to mode 03 as "none stored"', async () => {
    const sim = new SimulatedElm({ latencyMs: 0, dtcs: { stored: [], pending: [] } });
    const elm = new ElmClient(sim);
    await elm.connect();
    const r = await readDiagnostics(elm, 0);
    expect(r.stored).toEqual([]);
    expect(r.pending).toEqual([]);
    await elm.close();
  });

  it('runs between sensor requests of a live session', async () => {
    const session = new Session(new ElmClient(new SimulatedElm({ latencyMs: 0 })), STANDARD_SENSORS);
    const seen: string[] = [];
    session.onSample((s) => seen.push(s.sensorId));
    await session.start([{ sensorId: 'rpm', hz: 10 }]);
    await wait(100);
    const r = await session.readDiagnostics();
    expect(r.pending?.[0].code).toBe('P0171');
    const before = seen.length;
    await wait(200);
    expect(seen.length).toBeGreaterThan(before); // sensor polling carried on
    expect(session.status.state).toBe('running');
    await session.stop();
  });

  it('rejects when there is no live session', async () => {
    const session = new Session(new ElmClient(new SimulatedElm({ latencyMs: 0 })), STANDARD_SENSORS);
    await expect(session.readDiagnostics()).rejects.toThrow();
  });

  it('writes a report without cause claims', async () => {
    const sim = new SimulatedElm({ latencyMs: 0 });
    const elm = new ElmClient(sim);
    await elm.connect();
    const md = diagnosticsToMarkdown(await readDiagnostics(elm, Date.UTC(2026, 11, 15, 10, 0, 0)), assessLive({ ltft: 12, rpm: 800, battery: 14 }));
    expect(md).toContain('P0171: Gemisch zu mager');
    expect(md).toContain('Gespeicherte Fehler:** keine');
    expect(md).toContain('Nur gelesen');
    await elm.close();
  });
});

describe('live observations', () => {
  it('flags trims, voltage and cold engine, nothing otherwise', () => {
    expect(assessLive({ ltft: 3, stft: 2, battery: 14.1, rpm: 900, coolant: 90 })).toEqual([]);
    expect(assessLive({ ltft: 12 })[0].text).toMatch(/mager/);
    expect(assessLive({ ltft: -11 })[0].text).toMatch(/fett/);
    expect(assessLive({ battery: 12.4, rpm: 900 })[0].level).toBe('warn');
    expect(assessLive({ battery: 12.4, rpm: 0 })).toEqual([]); // engine off: 12.4 V is normal
    expect(assessLive({ coolant: 45 })[0].text).toMatch(/nicht warm/);
  });
});
