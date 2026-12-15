/**
 * Read-only diagnostics: stored / pending / permanent trouble codes (modes 03, 07, 0A),
 * monitor status and MIL (mode 01 PID 01), vehicle identification (mode 09), and a few
 * plain observations from live values. Nothing here clears codes or changes anything.
 */

import { ElmError } from './elm327';

// ---------------------------------------------------------------------------
// Trouble codes
// ---------------------------------------------------------------------------

export type DtcKind = 'stored' | 'pending' | 'permanent';

export interface Dtc {
  code: string;
  kind: DtcKind;
  description: string | null;
}

/** SAE J2012 two-byte code to text, e.g. [0x01, 0x71] -> "P0171". */
export function formatDtc(hi: number, lo: number): string {
  const letter = ['P', 'C', 'B', 'U'][(hi >> 6) & 3];
  const digit = (hi >> 4) & 3;
  const hex = (n: number) => n.toString(16).toUpperCase();
  return `${letter}${digit}${hex(hi & 0x0f)}${hex(lo >> 4)}${hex(lo & 0x0f)}`;
}

/**
 * Payload of a mode 03/07/0A answer. CAN adds a leading count byte (odd length),
 * older protocols do not (even length). 0000 is padding.
 */
export function decodeDtcBytes(payload: number[]): string[] {
  const data = payload.length % 2 === 1 ? payload.slice(1) : payload;
  const codes: string[] = [];
  for (let i = 0; i + 1 < data.length; i += 2) {
    if (data[i] === 0 && data[i + 1] === 0) continue;
    codes.push(formatDtc(data[i], data[i + 1]));
  }
  return codes;
}

/**
 * Generic SAE codes only. Manufacturer codes (P1xxx, P3xxx and many P2xxx) are not described:
 * the app does not guess them.
 */
export const DTC_TEXT: Readonly<Record<string, string>> = {
  P0011: 'Nockenwelle A: Zeitpunkt zu früh (Bank 1)',
  P0016: 'Kurbelwelle/Nockenwelle: Positionen passen nicht zusammen (Bank 1)',
  P0087: 'Kraftstoff-Raildruck zu niedrig',
  P0088: 'Kraftstoff-Raildruck zu hoch',
  P0089: 'Kraftstoffdruck-Regler: Leistung',
  P0101: 'Luftmassenmesser: Bereich/Leistung',
  P0102: 'Luftmassenmesser: Signal zu niedrig',
  P0103: 'Luftmassenmesser: Signal zu hoch',
  P0106: 'Saugrohrdruck-Sensor: Bereich/Leistung',
  P0107: 'Saugrohrdruck-Sensor: Signal zu niedrig',
  P0108: 'Saugrohrdruck-Sensor: Signal zu hoch',
  P0112: 'Ansauglufttemperatur: Signal zu niedrig',
  P0113: 'Ansauglufttemperatur: Signal zu hoch',
  P0117: 'Kühlmitteltemperatur: Signal zu niedrig',
  P0118: 'Kühlmitteltemperatur: Signal zu hoch',
  P0128: 'Kühlmittel-Thermostat: Temperatur unter Sollwert',
  P0171: 'Gemisch zu mager (Bank 1)',
  P0172: 'Gemisch zu fett (Bank 1)',
  P0190: 'Raildruck-Sensor: Stromkreis',
  P0191: 'Raildruck-Sensor: Bereich/Leistung',
  P0192: 'Raildruck-Sensor: Signal zu niedrig',
  P0193: 'Raildruck-Sensor: Signal zu hoch',
  P0230: 'Kraftstoffpumpe, Primärkreis: Stromkreis',
  P0234: 'Ladedruck zu hoch (Überladung)',
  P0236: 'Ladedruck-Sensor A: Bereich/Leistung',
  P0237: 'Ladedruck-Sensor A: Signal zu niedrig',
  P0238: 'Ladedruck-Sensor A: Signal zu hoch',
  P0299: 'Ladedruck zu niedrig (Unterladung)',
  P0300: 'Zufällige Zündaussetzer erkannt',
  P0301: 'Zündaussetzer Zylinder 1',
  P0302: 'Zündaussetzer Zylinder 2',
  P0303: 'Zündaussetzer Zylinder 3',
  P0335: 'Kurbelwellensensor A: Stromkreis',
  P0340: 'Nockenwellensensor A: Stromkreis (Bank 1)',
  P0420: 'Katalysator: Wirkungsgrad unter Grenzwert (Bank 1)',
  P0441: 'Tankentlüftung: falsche Durchflussmenge',
  P0442: 'Tankentlüftung: kleines Leck',
  P0443: 'Tankentlüftungsventil: Stromkreis',
  P0446: 'Tankentlüftung, Belüftungsventil: Stromkreis',
  P0455: 'Tankentlüftung: großes Leck',
  P0456: 'Tankentlüftung: sehr kleines Leck',
  P0627: 'Kraftstoffpumpen-Ansteuerung: Stromkreis offen',
  P0628: 'Kraftstoffpumpen-Ansteuerung: Signal zu niedrig',
  P0629: 'Kraftstoffpumpen-Ansteuerung: Signal zu hoch',
};

export function describeDtc(code: string): string | null {
  return DTC_TEXT[code.toUpperCase()] ?? null;
}

// ---------------------------------------------------------------------------
// Monitor status (mode 01 PID 01)
// ---------------------------------------------------------------------------

export interface MonitorEntry {
  id: string;
  name: string;
  supported: boolean;
  complete: boolean;
}

export interface MonitorStatus {
  milOn: boolean;
  /** Stored codes the engine ECU counts. */
  dtcCount: number;
  ignition: 'spark' | 'compression';
  monitors: MonitorEntry[];
}

const SPARK_TESTS = [
  ['catalyst', 'Katalysator'],
  ['heated_catalyst', 'Beheizter Katalysator'],
  ['evap', 'Tankentlüftung (EVAP)'],
  ['secondary_air', 'Sekundärluft'],
  ['ac', 'Klimaanlage'],
  ['o2', 'Lambdasonde'],
  ['o2_heater', 'Lambdasonden-Heizung'],
  ['egr', 'AGR / variable Steuerzeiten'],
] as const;

const COMPRESSION_TESTS = [
  ['nmhc', 'NMHC-Katalysator'],
  ['nox', 'NOx-Nachbehandlung'],
  ['reserved2', ''],
  ['boost', 'Ladedruck'],
  ['reserved4', ''],
  ['exhaust_sensor', 'Abgassensor'],
  ['pm', 'Partikelfilter'],
  ['egr', 'AGR / variable Steuerzeiten'],
] as const;

/** Payload bytes A..D of PID 01. Returns null when the answer is too short. */
export function parseMonitorStatus(payload: number[]): MonitorStatus | null {
  if (payload.length < 4) return null;
  const [a, b, c, d] = payload;
  const compression = (b & 0x08) !== 0;
  const monitors: MonitorEntry[] = [
    { id: 'misfire', name: 'Zündaussetzer', supported: (b & 0x01) !== 0, complete: (b & 0x10) === 0 },
    { id: 'fuel_system', name: 'Kraftstoffsystem', supported: (b & 0x02) !== 0, complete: (b & 0x20) === 0 },
    { id: 'components', name: 'Komponenten', supported: (b & 0x04) !== 0, complete: (b & 0x40) === 0 },
  ];
  const tests = compression ? COMPRESSION_TESTS : SPARK_TESTS;
  tests.forEach(([id, name], bit) => {
    if (!name) return;
    monitors.push({ id, name, supported: (c & (1 << bit)) !== 0, complete: (d & (1 << bit)) === 0 });
  });
  return {
    milOn: (a & 0x80) !== 0,
    dtcCount: a & 0x7f,
    ignition: compression ? 'compression' : 'spark',
    monitors: monitors.filter((m) => m.supported),
  };
}

// ---------------------------------------------------------------------------
// Vehicle information (mode 09)
// ---------------------------------------------------------------------------

const printable = (bytes: number[]) =>
  bytes.filter((x) => x >= 0x20 && x <= 0x7e).map((x) => String.fromCharCode(x)).join('').trim();

/** Payload of 0902: a count byte, then the ASCII VIN. */
export function decodeVin(payload: number[]): string | null {
  const text = printable(payload.slice(1));
  return text.length >= 11 ? text : null;
}

/** Payload of 0904: a count byte, then 16-byte ASCII calibration ids. */
export function decodeCalibrationIds(payload: number[]): string[] {
  const data = payload.slice(1);
  const ids: string[] = [];
  for (let i = 0; i < data.length; i += 16) {
    const id = printable(data.slice(i, i + 16));
    if (id) ids.push(id);
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Reading everything
// ---------------------------------------------------------------------------

/** What `readDiagnostics` needs from the adapter client (ElmClient implements it). */
export interface DiagClient {
  queryAll(request: string, header?: string): Promise<number[][]>;
}

export interface DiagnosticReport {
  at: number;
  status: MonitorStatus | null;
  /** null = the car does not answer this service. */
  stored: Dtc[] | null;
  pending: Dtc[] | null;
  permanent: Dtc[] | null;
  vin: string | null;
  calibrationIds: string[];
  notes: string[];
}

async function attempt(
  client: DiagClient,
  request: string,
  notes: string[],
  label: string,
): Promise<number[][] | null> {
  try {
    return await client.queryAll(request);
  } catch (e) {
    if (e instanceof ElmError && (e.code === 'no_data' || e.code === 'negative_response')) return null;
    notes.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

function toDtcs(answers: number[][] | null, kind: DtcKind): Dtc[] | null {
  if (!answers) return null;
  const seen = new Set<string>();
  const out: Dtc[] = [];
  for (const payload of answers) {
    for (const code of decodeDtcBytes(payload)) {
      if (seen.has(code)) continue;
      seen.add(code);
      out.push({ code, kind, description: describeDtc(code) });
    }
  }
  return out;
}

/**
 * Sends only 0101, 03, 07, 0A, 0902 and 0904. All of them pass the read-only gate.
 * `NO DATA` on 03/07 means "no codes" for most cars, on 0A it usually means "not supported".
 */
export async function readDiagnostics(client: DiagClient, now: number): Promise<DiagnosticReport> {
  const notes: string[] = [];

  const status = await attempt(client, '0101', notes, 'Monitor-Status');
  const stored = await attempt(client, '03', notes, 'Gespeicherte Fehler');
  const pending = await attempt(client, '07', notes, 'Ausstehende Fehler');
  const permanent = await attempt(client, '0A', notes, 'Permanente Fehler');
  const vin = await attempt(client, '0902', notes, 'Fahrgestellnummer');
  const cal = await attempt(client, '0904', notes, 'Kalibrier-ID');

  return {
    at: now,
    status: status?.[0] ? parseMonitorStatus(status[0]) : null,
    // No answer to 03/07 is read as "none stored": the ECU stays silent when there is nothing to report.
    stored: toDtcs(stored, 'stored') ?? [],
    pending: toDtcs(pending, 'pending') ?? [],
    permanent: toDtcs(permanent, 'permanent'),
    vin: vin?.[0] ? decodeVin(vin[0]) : null,
    calibrationIds: cal ? cal.flatMap(decodeCalibrationIds) : [],
    notes,
  };
}

// ---------------------------------------------------------------------------
// Plain observations from live values
// ---------------------------------------------------------------------------

export interface Finding {
  level: 'info' | 'warn';
  text: string;
}

/** Starting thresholds, not Toyota specifications. Observations, not a diagnosis. */
export const THRESHOLDS = { trimWarn: 10, voltageLow: 13.0, voltageHigh: 15.0, warmCoolant: 70 };

const signed = (v: number, digits = 1) => `${v > 0 ? '+' : ''}${v.toFixed(digits).replace('.', ',')}`;

export function assessLive(values: Record<string, number | undefined>): Finding[] {
  const out: Finding[] = [];
  const { ltft, stft, battery, rpm, coolant } = values;

  if (ltft !== undefined && Math.abs(ltft) >= THRESHOLDS.trimWarn) {
    out.push({
      level: 'warn',
      text:
        ltft > 0
          ? `Langzeit-Kraftstoffkorrektur ${signed(ltft)} %: Das Steuergerät gibt dauerhaft Kraftstoff dazu, das Gemisch läuft also eher mager. Mögliche Ursachen gibt es viele, die App nennt keine.`
          : `Langzeit-Kraftstoffkorrektur ${signed(ltft)} %: Das Steuergerät nimmt dauerhaft Kraftstoff weg, das Gemisch läuft also eher fett. Mögliche Ursachen gibt es viele, die App nennt keine.`,
    });
  }
  if (stft !== undefined && Math.abs(stft) >= 15) {
    out.push({
      level: 'info',
      text: `Kurzzeit-Kraftstoffkorrektur ${signed(stft)} %: starker Ausschlag in diesem Moment. Ein einzelner Wert sagt wenig; die Aufzeichnung zeigt, ob er wiederkommt.`,
    });
  }
  if (battery !== undefined && rpm !== undefined && rpm > 500) {
    if (battery < THRESHOLDS.voltageLow) {
      out.push({
        level: 'warn',
        text: `Spannung am Steuergerät ${battery.toFixed(1).replace('.', ',')} V bei laufendem Motor: niedriger als die üblichen 13 bis 15 V.`,
      });
    } else if (battery > THRESHOLDS.voltageHigh) {
      out.push({
        level: 'warn',
        text: `Spannung am Steuergerät ${battery.toFixed(1).replace('.', ',')} V bei laufendem Motor: höher als die üblichen 13 bis 15 V.`,
      });
    }
  }
  if (coolant !== undefined && coolant < THRESHOLDS.warmCoolant) {
    out.push({
      level: 'info',
      text: `Kühlmittel ${Math.round(coolant)} °C: Der Motor ist noch nicht warm. Für Aufzeichnungen bei „nur kalt“ ist das der richtige Zustand, für Vergleichswerte nicht.`,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Text export
// ---------------------------------------------------------------------------

function list(title: string, dtcs: Dtc[] | null): string[] {
  if (dtcs === null) return [`**${title}:** vom Fahrzeug nicht beantwortet`];
  if (!dtcs.length) return [`**${title}:** keine`];
  return [`**${title}:**`, ...dtcs.map((d) => `- ${d.code}${d.description ? `: ${d.description}` : ' (keine Beschreibung im App-Katalog)'}`)];
}

export function diagnosticsToMarkdown(report: DiagnosticReport, findings: Finding[] = []): string {
  const lines: string[] = ['# Diagnose-Auslesung', '', `Zeitpunkt: ${new Date(report.at).toISOString().replace('T', ' ').slice(0, 19)} UTC`];
  if (report.vin) lines.push(`Fahrgestellnummer: ${report.vin}`);
  if (report.calibrationIds.length) lines.push(`Kalibrier-ID: ${report.calibrationIds.join(', ')}`);
  lines.push('');
  if (report.status) {
    lines.push(`**Motorkontrollleuchte:** ${report.status.milOn ? 'an' : 'aus'}, ${report.status.dtcCount} gespeicherte(r) Fehler laut Steuergerät`, '');
  }
  lines.push(...list('Gespeicherte Fehler', report.stored), '');
  lines.push(...list('Ausstehende Fehler', report.pending), '');
  lines.push(...list('Permanente Fehler', report.permanent), '');
  if (report.status?.monitors.length) {
    lines.push('**Bereitschafts-Tests:**');
    for (const m of report.status.monitors) lines.push(`- ${m.name}: ${m.complete ? 'abgeschlossen' : 'noch nicht abgeschlossen'}`);
    lines.push('');
  }
  if (findings.length) {
    lines.push('**Beobachtungen zu Livewerten (keine Diagnose):**');
    for (const f of findings) lines.push(`- ${f.text}`);
    lines.push('');
  }
  if (report.notes.length) lines.push('**Hinweise beim Auslesen:**', ...report.notes.map((n) => `- ${n}`), '');
  lines.push('Nur gelesen. Es wurde nichts gelöscht, codiert oder verstellt.');
  return lines.join('\n');
}
