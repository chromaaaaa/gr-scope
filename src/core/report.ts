/**
 * Plain-text report for a workshop or a goodwill (Kulanz) request.
 * It states what the data shows and under which conditions. It does not name a
 * cause: that is for the workshop to find.
 */
import type { CutEvent } from './events';
import type { Pull } from './pulls';
import type { Sample } from './session';

export interface RunNotes {
  vehicle?: string;
  /** What the driver notices, in their own words. */
  symptom?: string;
  tankPercent?: number;
  ambientC?: number;
  /** What was changed since the last measurement (for example "neue Zündkerzen"). */
  change?: string;
  /** What the workshop is asked to check. */
  requestedChecks?: string;
  dtcStatus?: string;
}

export interface StartConditions {
  coolantC?: number;
  oilC?: number;
  intakeC?: number;
  ambientC?: number;
}

/** Temperatures from the first sample of each sensor in the recording. */
export function conditionsAtStart(samples: readonly Sample[]): StartConditions {
  const first = (id: string) => samples.find((s) => s.sensorId === id)?.value;
  return { coolantC: first('coolant'), oilC: first('oil_temp'), intakeC: first('iat'), ambientC: first('ambient') };
}

const f = (v: number, digits = 0) => v.toFixed(digits).replace('.', ',');
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);

export function buildReport(input: {
  createdAt: Date;
  notes: RunNotes;
  conditions: StartConditions;
  events: readonly CutEvent[];
  pulls: readonly Pull[];
}): string {
  const { notes, conditions: c, events, pulls } = input;
  const out: string[] = [];
  const day = input.createdAt.toISOString().slice(0, 10).split('-').reverse().join('.');

  out.push(`# Messbericht ${notes.vehicle ?? 'Fahrzeug'}`, '', `Erstellt am ${day} mit GR Yaris Scope.`);
  out.push('Die Daten stammen aus dem Standard-OBD-Zugang (ELM327-Adapter), nicht aus der Herstellerdiagnose.', '');

  if (notes.symptom) out.push('## Beschreibung', '', notes.symptom, '');

  const cond: string[] = [];
  if (c.coolantC !== undefined) cond.push(`Kühlmitteltemperatur beim Start: ${f(c.coolantC)} °C`);
  if (c.oilC !== undefined) cond.push(`Öltemperatur beim Start: ${f(c.oilC)} °C`);
  if (c.intakeC !== undefined) cond.push(`Ansauglufttemperatur beim Start: ${f(c.intakeC)} °C`);
  const ambient = notes.ambientC ?? c.ambientC;
  if (ambient !== undefined) cond.push(`Außentemperatur: ${f(ambient)} °C`);
  if (notes.tankPercent !== undefined) cond.push(`Tankinhalt: ${f(notes.tankPercent)} %`);
  if (notes.change) cond.push(`Seit der letzten Messung geändert: ${notes.change}`);
  if (notes.dtcStatus) cond.push(`Fehlerspeicher: ${notes.dtcStatus}`);
  if (cond.length) out.push('## Messbedingungen', '', ...cond.map((x) => `- ${x}`), '');

  out.push('## Ereignisse', '');
  if (events.length === 0) out.push('Keine Ereignisse aufgezeichnet.', '');
  else {
    out.push('| Zeit (UTC) | Ereignis | Beobachtung |', '| --- | --- | --- |');
    for (const e of events) out.push(`| ${clock(e.triggerT)} | ${e.label} | ${e.detail} |`);
    out.push('');
  }

  out.push('## Volllast-Züge', '');
  if (pulls.length === 0) out.push('Keine Volllast-Züge erkannt.', '');
  else {
    out.push(
      '| Start (UTC) | Dauer | Max. Drehzahl | Anstieg | Stärkster Abfall | Größter Saugrohrdruck-Einbruch |',
      '| --- | --- | --- | --- | --- | --- |',
    );
    for (const p of pulls) {
      out.push(
        `| ${clock(p.start)} | ${f(p.durationS, 1)} s | ${f(p.rpmMax)} U/min | ${f(p.rpmRisePerS)} U/min/s | ${f(p.rpmRateMin)} U/min/s | ${p.maxMapDropKpa === null ? 'n/a' : f(p.maxMapDropKpa) + ' kPa'} |`,
      );
    }
    out.push('');
  }

  if (notes.requestedChecks) out.push('## Bitte prüfen', '', notes.requestedChecks, '');
  return out.join('\n');
}
