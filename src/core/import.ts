/**
 * Log import: brings recordings made elsewhere into the app.
 *
 * Supported:
 *  - Car Scanner CSV: semicolon separated, columns SECONDS;PID;VALUE;UNITS...,
 *    decimal comma. Sensor names are matched to the app's sensor ids where they
 *    are known; everything else is kept under a name-derived id.
 *  - This app's own long CSV (time_ms,sensor_id,name,value,unit,out_of_range).
 */
import type { Sample } from './session';

export interface ImportedMeta {
  id: string;
  name: string;
  unit: string;
}

export interface ImportedLog {
  source: 'carscanner' | 'yaris-scope';
  samples: Sample[];
  meta: Map<string, ImportedMeta>;
  skippedRows: number;
}

/** Known display names (lower case) -> sensor id of the app. Unknown names stay as they are. */
const NAME_TO_ID: Record<string, string> = {
  motordrehzahl: 'rpm',
  'engine rpm': 'rpm',
  geschwindigkeit: 'speed',
  fahrzeuggeschwindigkeit: 'speed',
  'vehicle speed': 'speed',
  'berechnete motorlast': 'load',
  'calculated engine load': 'load',
  'kühlmitteltemperatur': 'coolant',
  'motorkühlmitteltemperatur': 'coolant',
  'engine coolant temperature': 'coolant',
  ansauglufttemperatur: 'iat',
  'intake air temperature': 'iat',
  'drosselklappenstellung': 'throttle',
  'throttle position': 'throttle',
  saugrohrdruck: 'map',
  'intake manifold absolute pressure': 'map',
  'intake manifold pressure': 'map',
  luftmassenstrom: 'maf',
  'mass air flow rate': 'maf',
  zündzeitpunkt: 'timing',
  'timing advance': 'timing',
  umgebungsdruck: 'baro',
  'barometric pressure': 'baro',
  'öltemperatur': 'oil_temp',
  'engine oil temperature': 'oil_temp',
};

export function slug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return s || 'unbekannt';
}

export function sensorIdFor(name: string): string {
  return NAME_TO_ID[name.trim().toLowerCase()] ?? slug(name);
}

/** Split one CSV line, honouring double quotes. */
export function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

const num = (s: string | undefined): number => {
  if (s === undefined) return NaN;
  const t = s.trim().replace(',', '.');
  return t === '' ? NaN : Number(t);
};

export function parseLog(text: string): ImportedLog {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length < 2) throw new Error('Die Datei enthält keine Messwerte.');

  const delimiter = lines[0].includes(';') ? ';' : ',';
  const header = splitCsvLine(lines[0], delimiter).map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);

  const meta = new Map<string, ImportedMeta>();
  const samples: Sample[] = [];
  let skipped = 0;

  if (col('time_ms') >= 0 && col('sensor_id') >= 0 && col('value') >= 0) {
    const ti = col('time_ms'), si = col('sensor_id'), ni = col('name'), vi = col('value'), ui = col('unit'), oi = col('out_of_range');
    for (const line of lines.slice(1)) {
      const f = splitCsvLine(line, delimiter);
      const t = num(f[ti]), v = num(f[vi]);
      if (!Number.isFinite(t) || !Number.isFinite(v) || !f[si]) { skipped++; continue; }
      const id = f[si];
      if (!meta.has(id)) meta.set(id, { id, name: ni >= 0 ? f[ni] : id, unit: ui >= 0 ? f[ui] : '' });
      samples.push({ t, sensorId: id, value: v, outOfRange: oi >= 0 && f[oi] === '1' });
    }
    return { source: 'yaris-scope', samples: samples.sort((a, b) => a.t - b.t), meta, skippedRows: skipped };
  }

  const si = col('seconds'), pi = col('pid'), vi = col('value'), ui = col('units');
  if (si < 0 || pi < 0 || vi < 0) {
    throw new Error('Unbekanntes Format: erwartet werden die Spalten SECONDS, PID und VALUE (Car Scanner) oder time_ms, sensor_id, value.');
  }
  for (const line of lines.slice(1)) {
    const f = splitCsvLine(line, delimiter);
    const sec = num(f[si]), v = num(f[vi]);
    const name = (f[pi] ?? '').trim();
    if (!Number.isFinite(sec) || !Number.isFinite(v) || !name) { skipped++; continue; }
    const id = sensorIdFor(name);
    if (!meta.has(id)) meta.set(id, { id, name, unit: ui >= 0 ? (f[ui] ?? '').trim() : '' });
    samples.push({ t: Math.round(sec * 1000), sensorId: id, value: v, outOfRange: false });
  }
  return { source: 'carscanner', samples: samples.sort((a, b) => a.t - b.t), meta, skippedRows: skipped };
}
