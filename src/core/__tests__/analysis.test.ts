import { describe, expect, it } from 'vitest';
import { alignPull, comparePulls, detectPulls } from '../pulls';
import { parseLog, sensorIdFor, slug, splitCsvLine } from '../import';
import type { Sample } from '../session';

const s = (t: number, sensorId: string, value: number): Sample => ({ t, sensorId, value, outOfRange: false });

/** One synthetic pull: rpm climbs from 3000 to 6500 over 12 s, throttle open. */
function pull(startMs: number, opts: { cut?: boolean } = {}): Sample[] {
  const out: Sample[] = [];
  for (let i = 0; i <= 120; i++) {
    const t = startMs + i * 100;
    let rpm = 3000 + i * 29;
    let map = 150;
    if (opts.cut && i > 60 && i < 75) { rpm = 3000 + 60 * 29 - (i - 60) * 40; map = 95; }
    out.push(s(t, 'rpm', rpm), s(t, 'throttle', 95), s(t, 'map', map));
  }
  return out;
}

describe('pull detection', () => {
  it('finds separate pulls and ignores cruising', () => {
    const samples = [
      ...Array.from({ length: 50 }, (_, i) => s(i * 100, 'rpm', 2000)), // cruising
      ...pull(10_000),
      ...Array.from({ length: 50 }, (_, i) => s(30_000 + i * 100, 'rpm', 1500)),
      ...pull(60_000, { cut: true }),
    ];
    const pulls = detectPulls(samples);
    expect(pulls).toHaveLength(2);
    expect(pulls[0].start).toBeGreaterThanOrEqual(10_000);
    expect(pulls[0].rpmMax).toBeCloseTo(6480, -1);
    expect(pulls[0].rpmRisePerS).toBeGreaterThan(250);
  });

  it('makes a power cut visible in the numbers', () => {
    const clean = detectPulls(pull(0))[0];
    const cut = detectPulls(pull(0, { cut: true }))[0];
    expect(clean.maxMapDropKpa).toBe(0);
    expect(cut.maxMapDropKpa).toBeGreaterThanOrEqual(50);
    expect(cut.rpmRateMin).toBeLessThan(-300);
    expect(clean.rpmRateMin).toBeGreaterThanOrEqual(0);
  });

  it('does not count a pull when the throttle is closed', () => {
    const samples: Sample[] = [];
    for (let i = 0; i <= 100; i++) samples.push(s(i * 100, 'rpm', 5000), s(i * 100, 'throttle', 10));
    expect(detectPulls(samples)).toHaveLength(0);
  });

  it('still works when no throttle was logged', () => {
    const samples = Array.from({ length: 80 }, (_, i) => s(i * 100, 'rpm', 4500));
    expect(detectPulls(samples)).toHaveLength(1);
  });

  it('compares two pulls and aligns them on a common axis', () => {
    const samples = [...pull(0), ...pull(50_000, { cut: true })];
    const [a, b] = detectPulls(samples);
    const rows = comparePulls(a, b);
    const drop = rows.find((r) => r.label.startsWith('Größter Saugrohrdruck'))!;
    expect(drop.a).toBe(0);
    expect(drop.delta).toBeGreaterThanOrEqual(50);
    const line = alignPull(samples, b, 'rpm');
    expect(line[0].x).toBe(0);
    expect(line[line.length - 1].x).toBeCloseTo(b.durationS, 5);
  });
});

describe('log import', () => {
  const carScanner = [
    '﻿SECONDS;PID;VALUE;UNITS;LATITUDE;LONGITUDE',
    '58789,5;Motordrehzahl;3512,5;U/min;48,1;11,5',
    '58789,6;[ECM] Low fuel pressure sensor;4,8;MPa;48,1;11,5',
    '58790,0;Motordrehzahl;3600;U/min;48,1;11,5',
    '58790,1;Geschwindigkeit;n/a;km/h;48,1;11,5', // not a number
    '',
  ].join('\r\n');

  it('reads Car Scanner exports (semicolons, decimal commas, BOM)', () => {
    const log = parseLog(carScanner);
    expect(log.source).toBe('carscanner');
    expect(log.samples).toHaveLength(3);
    expect(log.skippedRows).toBe(1);
    expect(log.samples[0]).toMatchObject({ sensorId: 'rpm', value: 3512.5, t: 58_789_500 });
    expect(log.meta.get('rpm')?.unit).toBe('U/min');
    expect(log.meta.get('ecm_low_fuel_pressure_sensor')?.name).toBe('[ECM] Low fuel pressure sensor');
  });

  it('round-trips the apps own CSV', () => {
    const csv = ['time_ms,sensor_id,name,value,unit,out_of_range', '0,rpm,Drehzahl,900,U/min,0', '250,rpm,Drehzahl,1500.123,U/min,1'].join('\n');
    const log = parseLog(csv);
    expect(log.source).toBe('yaris-scope');
    expect(log.samples.map((x) => x.value)).toEqual([900, 1500.123]);
    expect(log.samples[1].outOfRange).toBe(true);
  });

  it('feeds imported logs straight into pull detection', () => {
    const lines = ['SECONDS;PID;VALUE;UNITS'];
    for (let i = 0; i < 60; i++) lines.push(`${100 + i / 10};Motordrehzahl;${4000 + i * 20};U/min`.replace('.', ','));
    const log = parseLog(lines.join('\n'));
    expect(detectPulls(log.samples)).toHaveLength(1);
  });

  it('rejects unknown formats with a clear message', () => {
    expect(() => parseLog('a;b;c\n1;2;3')).toThrow(/Unbekanntes Format/);
    expect(() => parseLog('nur eine zeile')).toThrow(/keine Messwerte/);
  });

  it('helpers behave', () => {
    expect(slug('[ECM] Fuel cut elapsed time')).toBe('ecm_fuel_cut_elapsed_time');
    expect(slug('Kühlmittel-Äußeres')).toBe('kuehlmittel_aeusseres');
    expect(sensorIdFor('  Motordrehzahl ')).toBe('rpm');
    expect(splitCsvLine('a;"b;c";d', ';')).toEqual(['a', 'b;c', 'd']);
  });
});
