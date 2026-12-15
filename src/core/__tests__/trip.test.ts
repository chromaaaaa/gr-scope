import { describe, expect, it } from 'vitest';

import type { CutEvent } from '../events';
import type { SensorMeta } from '../recorder';
import { ElmClient } from '../elm327';
import { Session, type Sample } from '../session';
import { STANDARD_SENSORS } from '../catalog';
import { SimulatedElm } from './support/simulator';
import { evaluateTrip, tripToMarkdown } from '../trip';

const meta = new Map<string, SensorMeta>([
  ['rpm', { id: 'rpm', name: 'Drehzahl', unit: 'U/min' }],
  ['throttle', { id: 'throttle', name: 'Drosselklappe', unit: '%' }],
  ['coolant', { id: 'coolant', name: 'Kühlmitteltemperatur', unit: '°C' }],
  ['ltft', { id: 'ltft', name: 'Langzeit-Kraftstoffkorrektur', unit: '%' }],
  ['battery', { id: 'battery', name: 'Steuergerätespannung', unit: 'V' }],
  ['map', { id: 'map', name: 'Saugrohrdruck', unit: 'kPa' }],
]);

const T0 = 1_700_000_000_000;
const s = (t: number, sensorId: string, value: number, outOfRange = false): Sample => ({ t: T0 + t, sensorId, value, outOfRange });

/** 120 s drive: warm-up from 40 °C, a full-load pull from 30 s to 40 s. */
function drive(extra: Sample[] = []): Sample[] {
  const out: Sample[] = [];
  for (let t = 0; t <= 120_000; t += 200) {
    const pull = t >= 30_000 && t <= 40_000;
    out.push(s(t, 'rpm', pull ? 3600 + (t - 30_000) / 4 : 1800));
    out.push(s(t, 'throttle', pull ? 90 : 15));
    out.push(s(t, 'map', pull ? 180 : 60));
    if (t % 1000 === 0) {
      out.push(s(t, 'coolant', 40 + t / 3000)); // 40 -> 80 °C, passes 70 °C at 90 s
      out.push(s(t, 'battery', 14.1));
      out.push(s(t, 'ltft', 2));
    }
  }
  return [...out, ...extra].sort((a, b) => a.t - b.t);
}

const cutEvent = (id: string, at: number): CutEvent => ({
  id,
  rule: 'power_cut',
  label: 'Leistungseinbruch',
  triggerT: T0 + at,
  samples: [],
  detail: 'Saugrohrdruck fällt um 40 kPa.',
});

const base = { meta, startedAt: T0, endedAt: T0 + 120_000, endedBy: 'user' as const, sourceLabel: 'Simulator' };

describe('evaluateTrip', () => {
  it('summarises a quiet drive: duration, stats, pull, warm-up, no findings', () => {
    const ev = evaluateTrip({ ...base, samples: drive(), events: [] });
    expect(ev.durationS).toBe(120);
    expect(ev.pulls).toHaveLength(1);
    expect(ev.pulls[0].durationS).toBeCloseTo(10, 0);
    expect(ev.warmAtS).toBe(90);
    expect(ev.conditions.coolantC).toBe(40);
    expect(ev.peaks.rpm).toBeGreaterThan(6000);
    expect(ev.stats.find((x) => x.id === 'coolant')).toMatchObject({ min: 40, max: 80 });
    expect(ev.findings).toEqual([]);
    expect(ev.headline).toMatch(/Kein Leistungseinbruch erkannt, 1 Volllast-Zug/);
  });

  it('attaches the situation to events and finds what they have in common', () => {
    const ev = evaluateTrip({ ...base, samples: drive(), events: [cutEvent('a', 33_000), cutEvent('b', 37_000)] });
    expect(ev.events[0].at.rpm).toBeGreaterThan(4000);
    expect(ev.events[0].at.coolant).toBeLessThan(70);
    expect(ev.events.every((e) => e.pullIndex === 0)).toBe(true);
    expect(ev.eventPattern.join(' ')).toMatch(/alle bei kaltem Motor/);
    expect(ev.eventPattern.join(' ')).toMatch(/2 von 2 Ereignissen lagen innerhalb/);
    expect(ev.headline).toMatch(/2 Leistungseinbruch-Ereignisse/);
  });

  it('gives no pattern for a single event', () => {
    const ev = evaluateTrip({ ...base, samples: drive(), events: [cutEvent('a', 33_000)] });
    expect(ev.eventPattern).toEqual([]);
  });

  it('flags long-term fuel trim, voltage, and out-of-range values without naming a cause', () => {
    const samples = drive([s(5_000, 'ltft', 40), s(6_000, 'ltft', 40), s(7_000, 'battery', 11.8), s(8_000, 'coolant', 300, true)]);
    for (let t = 0; t <= 120_000; t += 1000) samples.push(s(t + 1, 'ltft', 22));
    const ev = evaluateTrip({ ...base, samples, events: [] });
    const text = ev.findings.map((f) => f.text).join('\n');
    expect(text).toMatch(/Langzeit-Kraftstoffkorrektur im Mittel/);
    expect(text).toMatch(/Spannung am Steuergerät bei laufendem Motor zwischen 11,8 V/);
    expect(text).toMatch(/Kühlmitteltemperatur: 1 von \d+ Werten lagen außerhalb/);
    expect(text).not.toMatch(/Defekt|kaputt|Ursache ist/i);
  });

  it('notes a lost connection and short drives', () => {
    const ev = evaluateTrip({ ...base, samples: drive().filter((x) => x.t < T0 + 20_000), events: [], endedAt: T0 + 20_000, endedBy: 'lost' });
    const text = ev.findings.map((f) => f.text).join('\n');
    expect(text).toMatch(/Sehr kurze Aufzeichnung/);
    expect(text).toMatch(/Verbindung zum Adapter ist abgebrochen/);
  });

  it('handles an empty drive', () => {
    const ev = evaluateTrip({ ...base, samples: [], events: [] });
    expect(ev.headline).toBe('Keine Daten aufgezeichnet.');
    expect(ev.stats).toEqual([]);
    expect(tripToMarkdown(ev)).toMatch(/Fahrt-Auswertung/);
  });

  it('writes a markdown report with the sections a workshop needs', () => {
    const ev = evaluateTrip({ ...base, samples: drive(), events: [cutEvent('a', 33_000), cutEvent('b', 37_000)] });
    const md = tripToMarkdown(ev, { notes: 'Schnitt bei 4.900 U/min, nur kalt', createdAt: new Date('2026-12-15T10:00:00Z') });
    expect(md).toMatch(/^# Fahrt-Auswertung Toyota GR Yaris/);
    expect(md).toMatch(/15\.12\.2026/);
    for (const h of ['## Beschreibung', '## Überblick', '## Auffälligkeiten', '## Ereignisse', '## Volllast-Züge', '## Werte der Fahrt']) {
      expect(md).toContain(h);
    }
    expect(md).toMatch(/Schnitt bei 4\.900 U\/min, nur kalt/);
    expect(md).toMatch(/keine Diagnose/);
  });

  it('evaluates a real session against the simulator, end to end', async () => {
    const session = new Session(new ElmClient(new SimulatedElm({ latencyMs: 0 })), STANDARD_SENSORS);
    const samples: Sample[] = [];
    session.onSample((x) => samples.push(x));
    const startedAt = Date.now();
    await session.start([
      { sensorId: 'rpm', hz: 20 },
      { sensorId: 'speed', hz: 10 },
      { sensorId: 'coolant', hz: 2 },
    ]);
    await new Promise((r) => setTimeout(r, 400));
    await session.stop();
    const names = new Map(STANDARD_SENSORS.map((x) => [x.id, { id: x.id, name: x.name, unit: x.unit }]));
    const ev = evaluateTrip({ samples, events: [], meta: names, startedAt, endedAt: Date.now(), endedBy: 'user', sourceLabel: 'Simulator' });
    expect(ev.sampleCount).toBe(samples.length);
    expect(ev.sampleCount).toBeGreaterThan(5);
    expect(ev.stats.map((x) => x.id)).toEqual(expect.arrayContaining(['rpm', 'speed', 'coolant']));
  });
});
