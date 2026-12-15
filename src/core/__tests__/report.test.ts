import { describe, expect, it } from 'vitest';
import { BUILTIN_PROFILES } from '../scheduler';
import { buildReport, conditionsAtStart } from '../report';
import { detectPulls } from '../pulls';
import type { CutEvent } from '../events';
import type { Sample } from '../session';

const s = (t: number, sensorId: string, value: number): Sample => ({ t, sensorId, value, outOfRange: false });

describe('cut-hunter profile', () => {
  it('exists and asks for the values the event rule needs', () => {
    const p = BUILTIN_PROFILES.find((x) => x.id === 'cut')!;
    const ids = p.entries.map((e) => e.sensorId);
    for (const need of ['rpm', 'map', 'throttle', 'maf']) expect(ids).toContain(need);
    const demand = p.entries.reduce((sum, e) => sum + e.hz, 0);
    expect(demand).toBeLessThan(20); // fits a typical adapter without slowing everything down
  });
});

describe('report', () => {
  const samples: Sample[] = [s(0, 'coolant', 14), s(0, 'oil_temp', 12), s(0, 'iat', 9)];
  for (let i = 0; i <= 80; i++) samples.push(s(10_000 + i * 100, 'rpm', 4000 + i * 12), s(10_000 + i * 100, 'throttle', 95));
  const event: CutEvent = {
    id: 'ev-1',
    rule: 'power_cut',
    label: 'Ladedruck-Einbruch bei Volllast',
    triggerT: 14_000,
    samples: [],
    detail: 'Saugrohrdruck −42 kPa in 0,6 s bei Drosselklappe mindestens 92 % bei 4.900 U/min.',
  };

  it('states conditions, events and pulls without naming a cause', () => {
    const text = buildReport({
      createdAt: new Date('2026-12-15T10:00:00Z'),
      notes: {
        vehicle: 'Toyota GR Yaris',
        symptom: 'Kurze Leistungsschnitte bei ca. 4.900 U/min unter Volllast, nur bei kaltem Motor.',
        tankPercent: 50,
        change: 'neue Zündkerzen',
        dtcStatus: 'kein Code gespeichert',
        requestedChecks: 'Bitte Kraftstoffversorgung prüfen (Förderdruck und Fördermenge).',
      },
      conditions: conditionsAtStart(samples),
      events: [event],
      pulls: detectPulls(samples),
    });
    expect(text).toContain('# Messbericht Toyota GR Yaris');
    expect(text).toContain('15.12.2026');
    expect(text).toContain('Kühlmitteltemperatur beim Start: 14 °C');
    expect(text).toContain('Tankinhalt: 50 %');
    expect(text).toContain('neue Zündkerzen');
    expect(text).toContain('Ladedruck-Einbruch bei Volllast');
    expect(text).toContain('## Volllast-Züge');
    expect(text).toContain('Bitte Kraftstoffversorgung prüfen');
    expect(text).not.toMatch(/Ursache|defekt|Pumpe ist/i);
  });

  it('says so when there is nothing to report', () => {
    const text = buildReport({ createdAt: new Date('2026-12-15T10:00:00Z'), notes: {}, conditions: {}, events: [], pulls: [] });
    expect(text).toContain('Keine Ereignisse aufgezeichnet.');
    expect(text).toContain('Keine Volllast-Züge erkannt.');
  });
});
