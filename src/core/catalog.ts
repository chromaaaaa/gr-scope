/**
 * Sensor catalog.
 *
 * Every sensor is DATA (offset/length/scale), never code, so entries can be
 * loaded from a JSON file and checked by the safety gate without `eval`.
 * Manufacturer-specific entries ship with `verified: false` until somebody has
 * compared them against a real car; the app never invents Toyota identifiers.
 */

import { checkCommand } from './safety';

export type Category = 'engine' | 'fuel' | 'air' | 'temperature' | 'vehicle' | 'electrical';

export interface Decode {
  /** First data byte inside the response payload (after service + id bytes). */
  offset: number;
  /** Number of bytes, big-endian. */
  length: number;
  scale: number;
  add: number;
  signed?: boolean;
}

export interface Sensor {
  id: string;
  name: string;
  unit: string;
  category: Category;
  /** Request, e.g. "010C" (standard) or "22F40C"-style (manufacturer). */
  request: string;
  /** Target ECU request header, e.g. "7E0". Omit for functional (7DF) requests. */
  header?: string;
  decode: Decode;
  /** Plausible physical range; values outside are flagged, not dropped. */
  min: number;
  max: number;
  /** Default polling rate in Hz when the sensor is selected. */
  defaultHz: number;
  source: 'standard' | 'manufacturer';
  /** Has this been compared against a real car? Standard SAE PIDs: true. */
  verified: boolean;
  note?: string;
}

export function decodeValue(d: Decode, payload: number[]): number | null {
  if (payload.length < d.offset + d.length) return null;
  let raw = 0;
  for (let i = 0; i < d.length; i++) raw = raw * 256 + payload[d.offset + i];
  if (d.signed) {
    const bits = d.length * 8;
    if (raw >= 2 ** (bits - 1)) raw -= 2 ** bits;
  }
  return raw * d.scale + d.add;
}

const std = (
  pid: string,
  id: string,
  name: string,
  unit: string,
  category: Category,
  decode: Decode,
  min: number,
  max: number,
  defaultHz: number,
  note?: string,
): Sensor => ({
  id,
  name,
  unit,
  category,
  request: `01${pid}`,
  decode,
  min,
  max,
  defaultHz,
  source: 'standard',
  verified: true,
  note,
});

const a = (scale: number, add = 0): Decode => ({ offset: 0, length: 1, scale, add });
const ab = (scale: number, add = 0): Decode => ({ offset: 0, length: 2, scale, add });

/** SAE J1979 mode 01. Payload offset 0 = first data byte (A). */
export const STANDARD_SENSORS: Sensor[] = [
  std('04', 'load', 'Motorlast', '%', 'engine', a(100 / 255), 0, 100, 2),
  std('05', 'coolant', 'Kühlmitteltemperatur', '°C', 'temperature', a(1, -40), -40, 130, 0.5),
  std('06', 'stft', 'Kraftstoffkorrektur kurz (B1)', '%', 'fuel', a(100 / 128, -100), -30, 30, 1),
  std('07', 'ltft', 'Kraftstoffkorrektur lang (B1)', '%', 'fuel', a(100 / 128, -100), -30, 30, 0.5),
  std('0B', 'map', 'Saugrohrdruck (absolut)', 'kPa', 'air', a(1), 10, 400, 5),
  std('0C', 'rpm', 'Drehzahl', 'U/min', 'engine', ab(0.25), 0, 8000, 5),
  std('0D', 'speed', 'Geschwindigkeit', 'km/h', 'vehicle', a(1), 0, 300, 2),
  std('0E', 'timing', 'Zündwinkel', '°', 'engine', a(0.5, -64), -30, 60, 2),
  std('0F', 'iat', 'Ansauglufttemperatur', '°C', 'temperature', a(1, -40), -40, 120, 0.5),
  std('10', 'maf', 'Luftmasse (MAF)', 'g/s', 'air', ab(0.01), 0, 500, 2),
  std('11', 'throttle', 'Drosselklappe', '%', 'engine', a(100 / 255), 0, 100, 3),
  std('1F', 'runtime', 'Laufzeit seit Start', 's', 'engine', ab(1), 0, 65535, 0.1),
  std('23', 'rail', 'Kraftstoff-Raildruck', 'kPa', 'fuel', ab(10), 0, 40000, 1),
  std('2F', 'fuel_level', 'Tankinhalt', '%', 'fuel', a(100 / 255), 0, 100, 0.1),
  std('33', 'baro', 'Umgebungsdruck', 'kPa', 'air', a(1), 60, 115, 0.2),
  std('42', 'battery', 'Steuergerätespannung', 'V', 'electrical', ab(0.001), 8, 17, 0.5),
  std('43', 'abs_load', 'Absolute Last', '%', 'engine', ab(100 / 255), 0, 400, 1),
  std('44', 'lambda_cmd', 'Lambda Soll', 'λ', 'fuel', ab(1 / 32768), 0, 2, 1),
  std('46', 'ambient', 'Außentemperatur', '°C', 'temperature', a(1, -40), -40, 60, 0.1),
  std('5C', 'oil_temp', 'Öltemperatur', '°C', 'temperature', a(1, -40), -40, 180, 0.5, 'Nicht jedes Fahrzeug unterstützt diese PID.'),
  std('5E', 'fuel_rate', 'Kraftstoffverbrauch', 'L/h', 'fuel', ab(0.05), 0, 300, 1),

  // --- Weitere SAE-J1979-Werte. Das Auto meldet selbst, welche davon es kennt; der Rest wird nie abgefragt. ---
  std('08', 'stft2', 'Kraftstoffkorrektur kurz (B2)', '%', 'fuel', a(100 / 128, -100), -30, 30, 1),
  std('09', 'ltft2', 'Kraftstoffkorrektur lang (B2)', '%', 'fuel', a(100 / 128, -100), -30, 30, 0.5),
  std('0A', 'fuel_press', 'Kraftstoffdruck (Niederdruck)', 'kPa', 'fuel', a(3), 0, 765, 1),
  std('14', 'o2_b1s1', 'Sonde B1S1 (Spannung)', 'V', 'fuel', a(0.005), 0, 1.3, 1),
  std('15', 'o2_b1s2', 'Sonde B1S2 (Spannung)', 'V', 'fuel', a(0.005), 0, 1.3, 1),
  std('16', 'o2_b1s3', 'Sonde B1S3 (Spannung)', 'V', 'fuel', a(0.005), 0, 1.3, 1),
  std('17', 'o2_b1s4', 'Sonde B1S4 (Spannung)', 'V', 'fuel', a(0.005), 0, 1.3, 1),
  std('18', 'o2_b2s1', 'Sonde B2S1 (Spannung)', 'V', 'fuel', a(0.005), 0, 1.3, 1),
  std('19', 'o2_b2s2', 'Sonde B2S2 (Spannung)', 'V', 'fuel', a(0.005), 0, 1.3, 1),
  std('1A', 'o2_b2s3', 'Sonde B2S3 (Spannung)', 'V', 'fuel', a(0.005), 0, 1.3, 1),
  std('1B', 'o2_b2s4', 'Sonde B2S4 (Spannung)', 'V', 'fuel', a(0.005), 0, 1.3, 1),
  std('21', 'dist_mil', 'Strecke mit Motorkontrollleuchte', 'km', 'vehicle', ab(1), 0, 65535, 0.05),
  std('22', 'rail_rel', 'Raildruck (relativ zum Saugrohr)', 'kPa', 'fuel', ab(0.079), 0, 5200, 1),
  std('24', 'lam_b1s1', 'Breitband-Lambda B1S1', 'λ', 'fuel', ab(2 / 65536), 0, 2, 2, 'Breitbandsonde: Messwert Lambda.'),
  std('25', 'lam_b1s2', 'Breitband-Lambda B1S2', 'λ', 'fuel', ab(2 / 65536), 0, 2, 1),
  std('26', 'lam_b1s3', 'Breitband-Lambda B1S3', 'λ', 'fuel', ab(2 / 65536), 0, 2, 1),
  std('27', 'lam_b1s4', 'Breitband-Lambda B1S4', 'λ', 'fuel', ab(2 / 65536), 0, 2, 1),
  std('28', 'lam_b2s1', 'Breitband-Lambda B2S1', 'λ', 'fuel', ab(2 / 65536), 0, 2, 1),
  std('29', 'lam_b2s2', 'Breitband-Lambda B2S2', 'λ', 'fuel', ab(2 / 65536), 0, 2, 1),
  std('2A', 'lam_b2s3', 'Breitband-Lambda B2S3', 'λ', 'fuel', ab(2 / 65536), 0, 2, 1),
  std('2B', 'lam_b2s4', 'Breitband-Lambda B2S4', 'λ', 'fuel', ab(2 / 65536), 0, 2, 1),
  std('2C', 'egr_cmd', 'AGR Soll', '%', 'engine', a(100 / 255), 0, 100, 0.5),
  std('2D', 'egr_err', 'AGR Fehler', '%', 'engine', a(100 / 128, -100), -100, 100, 0.5),
  std('2E', 'evap_cmd', 'Tankentlüftung Soll', '%', 'fuel', a(100 / 255), 0, 100, 0.5),
  std('30', 'warmups', 'Warmlaufzyklen seit Fehler löschen', '', 'engine', a(1), 0, 255, 0.05),
  std('31', 'dist_clear', 'Strecke seit Fehler löschen', 'km', 'vehicle', ab(1), 0, 65535, 0.05),
  std('32', 'evap_press', 'Verdunstungsdruck (Tank)', 'Pa', 'fuel', { offset: 0, length: 2, scale: 0.25, add: 0, signed: true }, -8192, 8192, 0.5),
  std('3C', 'cat_b1s1', 'Katalysatortemperatur B1S1', '°C', 'temperature', ab(0.1, -40), -40, 1200, 0.5),
  std('3D', 'cat_b2s1', 'Katalysatortemperatur B2S1', '°C', 'temperature', ab(0.1, -40), -40, 1200, 0.5),
  std('3E', 'cat_b1s2', 'Katalysatortemperatur B1S2', '°C', 'temperature', ab(0.1, -40), -40, 1200, 0.5),
  std('3F', 'cat_b2s2', 'Katalysatortemperatur B2S2', '°C', 'temperature', ab(0.1, -40), -40, 1200, 0.5),
  std('45', 'throttle_rel', 'Drosselklappe relativ', '%', 'engine', a(100 / 255), 0, 100, 1),
  std('47', 'throttle_b', 'Drosselklappe B', '%', 'engine', a(100 / 255), 0, 100, 1),
  std('49', 'pedal_d', 'Fahrpedal D', '%', 'engine', a(100 / 255), 0, 100, 3),
  std('4A', 'pedal_e', 'Fahrpedal E', '%', 'engine', a(100 / 255), 0, 100, 3),
  std('4B', 'pedal_f', 'Fahrpedal F', '%', 'engine', a(100 / 255), 0, 100, 3),
  std('4C', 'throttle_cmd', 'Drosselklappe Soll', '%', 'engine', a(100 / 255), 0, 100, 2),
  std('4D', 'mil_time', 'Zeit mit Motorkontrollleuchte', 'min', 'engine', ab(1), 0, 65535, 0.05),
  std('4E', 'clear_time', 'Zeit seit Fehler löschen', 'min', 'engine', ab(1), 0, 65535, 0.05),
  std('52', 'ethanol', 'Ethanolanteil', '%', 'fuel', a(100 / 255), 0, 100, 0.1),
  std('5A', 'pedal_rel', 'Fahrpedal relativ', '%', 'engine', a(100 / 255), 0, 100, 3),
  std('5D', 'inj_timing', 'Einspritzbeginn', '°', 'engine', ab(1 / 128, -210), -210, 302, 1),
  std('61', 'torque_demand', 'Wunschmoment', '%', 'engine', a(1, -125), -125, 130, 2),
  std('62', 'torque_actual', 'Istmoment', '%', 'engine', a(1, -125), -125, 130, 2),
  std('63', 'torque_ref', 'Referenzmoment', 'Nm', 'engine', ab(1), 0, 2000, 0.2),
  {
    id: 'boost_cmd',
    name: 'Ladedruck Soll (absolut)',
    unit: 'kPa',
    category: 'air',
    request: '0170',
    decode: { offset: 1, length: 2, scale: 0.03125, add: 0 },
    min: 0,
    max: 600,
    defaultHz: 3,
    source: 'standard',
    verified: false,
    note: 'SAE J1979 PID 70; Aufbau noch nicht an einem echten Auto geprüft.',
  },
  {
    id: 'boost_act',
    name: 'Ladedruck Ist (absolut)',
    unit: 'kPa',
    category: 'air',
    request: '0170',
    decode: { offset: 3, length: 2, scale: 0.03125, add: 0 },
    min: 0,
    max: 600,
    defaultHz: 5,
    source: 'standard',
    verified: false,
    note: 'SAE J1979 PID 70; Aufbau noch nicht an einem echten Auto geprüft. Wird für den relativen Ladedruck bevorzugt.',
  },
];

/**
 * Data bytes in the answer to each mode-01 PID (SAE J1979). Needed to cut a combined answer to a
 * multi-PID request into its parts. A wrong entry can never produce a wrong value: the parser checks
 * that every part starts with the PID it expects and gives up on the whole answer otherwise.
 */
export const PID_BYTES: Readonly<Record<string, number>> = {
  '04': 1, '05': 1, '06': 1, '07': 1, '08': 1, '09': 1, '0A': 1, '0B': 1, '0C': 2, '0D': 1, '0E': 1, '0F': 1,
  '10': 2, '11': 1, '14': 2, '15': 2, '16': 2, '17': 2, '18': 2, '19': 2, '1A': 2, '1B': 2, '1F': 2,
  '21': 2, '22': 2, '23': 2, '24': 4, '25': 4, '26': 4, '27': 4, '28': 4, '29': 4, '2A': 4, '2B': 4,
  '2C': 1, '2D': 1, '2E': 1, '2F': 1, '30': 1, '31': 2, '32': 2, '33': 1, '3C': 2, '3D': 2, '3E': 2, '3F': 2,
  '42': 2, '43': 2, '44': 2, '45': 1, '46': 1, '47': 1, '49': 1, '4A': 1, '4B': 1, '4C': 1, '4D': 2, '4E': 2,
  '52': 1, '5A': 1, '5C': 1, '5D': 2, '5E': 2, '61': 1, '62': 1, '63': 2,
};

/** The PID ("0C") of a sensor that can share one request with others, or null if it must be asked alone. */
export function batchPid(s: Sensor): string | null {
  if (s.source !== 'standard' || !s.verified || s.header) return null;
  const m = /^01([0-9A-F]{2})$/.exec(s.request.toUpperCase());
  return m && PID_BYTES[m[1]] !== undefined ? m[1] : null;
}

export const SENSOR_BY_ID: ReadonlyMap<string, Sensor> = new Map(
  STANDARD_SENSORS.map((s) => [s.id, s]),
);

/** Values the app computes itself from other sensors (never requested from the car). */
export interface DerivedSensor {
  id: string;
  name: string;
  unit: string;
  category: Category;
  min: number;
  max: number;
  decimals: number;
}

export const DERIVED_SENSORS: DerivedSensor[] = [
  {
    id: 'boost',
    name: 'Ladedruck (relativ)',
    unit: 'bar',
    category: 'air',
    min: -1,
    max: 2.5,
    decimals: 2,
  },
];

// ---------------------------------------------------------------------------
// User-supplied manufacturer sensors (JSON). Nothing here is shipped by us.
// ---------------------------------------------------------------------------

export interface CustomSensorFile {
  sensors: Array<Partial<Sensor> & { id: string; request: string; decode: Decode }>;
}

/** Validate and normalise user-supplied sensors. Returns accepted + errors. */
export function loadCustomSensors(file: CustomSensorFile): {
  accepted: Sensor[];
  errors: string[];
} {
  const accepted: Sensor[] = [];
  const errors: string[] = [];
  const seen = new Set<string>(SENSOR_BY_ID.keys());

  for (const raw of file.sensors ?? []) {
    const where = `sensor "${raw?.id ?? '?'}"`;
    if (!raw || typeof raw.id !== 'string' || !/^[a-z][a-z0-9_]{1,31}$/.test(raw.id)) {
      errors.push(`${where}: id must match /^[a-z][a-z0-9_]{1,31}$/`);
      continue;
    }
    if (seen.has(raw.id)) {
      errors.push(`${where}: duplicate id`);
      continue;
    }
    const gate = checkCommand(raw.request);
    if (!gate.ok) {
      errors.push(`${where}: ${gate.reason}`);
      continue;
    }
    const d = raw.decode;
    if (
      !d ||
      !Number.isInteger(d.offset) || d.offset < 0 ||
      !Number.isInteger(d.length) || d.length < 1 || d.length > 4 ||
      !Number.isFinite(d.scale) || !Number.isFinite(d.add)
    ) {
      errors.push(`${where}: invalid decode definition`);
      continue;
    }
    if (raw.header !== undefined && !/^(?:[0-9A-F]{3}|[0-9A-F]{8})$/.test(raw.header)) {
      errors.push(`${where}: header must be 3 or 8 hex digits`);
      continue;
    }
    seen.add(raw.id);
    accepted.push({
      id: raw.id,
      name: raw.name ?? raw.id,
      unit: raw.unit ?? '',
      category: raw.category ?? 'engine',
      request: gate.command,
      header: raw.header,
      decode: d,
      min: raw.min ?? -Infinity,
      max: raw.max ?? Infinity,
      defaultHz: Math.min(Math.max(raw.defaultHz ?? 1, 0.1), 10),
      source: 'manufacturer',
      verified: raw.verified === true,
      note: raw.note,
    });
  }
  return { accepted, errors };
}
