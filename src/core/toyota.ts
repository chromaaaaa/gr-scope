/**
 * GR Yaris manufacturer values, taken ONLY from what community sources
 * publish with a concrete definition:
 *
 *   - github.com/2m/gry  exportedPIDs.csv (Torque export)
 *   - gr-zoo.com thread "PIDs reverse engineered revisited"
 *   - 2m.lt/blog/reverse-engineering-pids
 *
 * Nothing here is verified by this app. Every entry has `verified: false`.
 * The request is "22" + the 4-hex-digit identifier (Torque writes it as
 * "0x22" followed by the identifier, e.g. 0x221059 = service 22, id 1059).
 *
 * Left out on purpose:
 *   - Tire pressure sensors (need extra AT commands the read-only gate does not allow)
 *   - Parking brake (written "2162" with "BIT(A:1)": bit numbering is unclear)
 *   - Boost target, knock, fuel cut, low fuel pressure scaling: no formula published
 */

import { loadCustomSensors, type CustomSensorFile, type Sensor } from './catalog';

const SOURCE = 'Community-Angabe (2m/gry, gr-zoo), nicht am eigenen Auto geprüft.';

export const GR_YARIS_SENSOR_FILE: CustomSensorFile = {
  sensors: [
    {
      id: 'gr_accel',
      name: 'Gaspedal (Toyota)',
      unit: '%',
      category: 'engine',
      request: '221059',
      header: '700',
      decode: { offset: 0, length: 1, scale: 1 / 1.42, add: -41 / 1.42 },
      min: 0,
      max: 100,
      defaultHz: 3,
      verified: false,
      note: `Formel (A-41)/1.42. Offset und Skala sind laut Forum je Auto anzupassen. ${SOURCE}`,
    },
    {
      id: 'gr_bplus',
      name: 'Bordspannung B+ (Toyota)',
      unit: 'V',
      category: 'electrical',
      request: '221021',
      header: '7C0',
      decode: { offset: 0, length: 1, scale: 0.1, add: 0 },
      min: 0,
      max: 20,
      defaultHz: 0.5,
      verified: false,
      note: `Formel A/10. ${SOURCE}`,
    },
    {
      id: 'gr_oilpress',
      name: 'Motoröldruck (Toyota)',
      unit: 'kPa',
      category: 'engine',
      request: '221074',
      header: '700',
      decode: { offset: 0, length: 2, scale: 10 / 128, add: 0 },
      min: 0,
      max: 700,
      defaultHz: 1,
      verified: false,
      note: `Formel ((A*256+B)*10)/128. Die CSV nennt 0–100 kPa, das Forum 0–6 bar; der Wertebereich ist hier großzügig. ${SOURCE}`,
    },
    {
      id: 'gr_transoil',
      name: 'Getriebeöl-Temperatur (Toyota)',
      unit: '°C',
      category: 'temperature',
      request: '221638',
      header: '700',
      decode: { offset: 0, length: 2, scale: 1 / 256, add: -40 },
      min: -40,
      max: 150,
      defaultHz: 0.5,
      verified: false,
      note: `Formel A + B/256 - 40. Was genau gemessen wird (Getriebe oder 4WD-Kupplung), ist im Forum offen. ${SOURCE}`,
    },
    {
      id: 'gr_coupling',
      name: 'Kupplung 4WD, Temperatur (Toyota)',
      unit: '°C',
      category: 'temperature',
      request: '221026',
      header: '7B1',
      decode: { offset: 0, length: 2, scale: 1 / 128, add: 0 },
      min: -20,
      max: 150,
      defaultHz: 0.5,
      verified: false,
      note: `Formel (A*256+B)/128. Im Forum von niemandem bestätigt. ${SOURCE}`,
    },
    {
      id: 'gr_mastercyl',
      name: 'Hauptbremszylinder, Temperatur (Toyota)',
      unit: '°C',
      category: 'temperature',
      request: '221006',
      header: '7B0',
      decode: { offset: 0, length: 1, scale: 1, add: -80 },
      min: -40,
      max: 150,
      defaultHz: 0.3,
      verified: false,
      note: `Formel A-80. ${SOURCE}`,
    },
    {
      id: 'gr_steer',
      name: 'Lenkwinkel (Toyota)',
      unit: '°',
      category: 'vehicle',
      request: '221004',
      header: '7B3',
      decode: { offset: 0, length: 2, scale: 1.5, add: 0, signed: true },
      min: -410,
      max: 410,
      defaultHz: 2,
      verified: false,
      note: `Formel (SIGNED(A)*256+B)*1.5. ${SOURCE}`,
    },
    {
      id: 'gr_misfire1',
      name: 'Aussetzer Zylinder 1 (Toyota)',
      unit: '',
      category: 'engine',
      request: '2210A6',
      header: '700',
      decode: { offset: 0, length: 1, scale: 1, add: 0 },
      min: 0,
      max: 100,
      defaultHz: 1,
      verified: false,
      note: `gr-zoo nennt Header 700 und Formel "A", aber keine Einheit und keine Antwortlänge. Zylinder 2 und 3 sind dort nur als B und C angedeutet, ohne Adresse. ${SOURCE}`,
    },
    // Raw probes: the sources name the identifier and the ECU but publish no
    // formula. These log the first two data bytes as one number, so you can see
    // WHICH value moves during a cut. The unit is deliberately empty.
    {
      id: 'gr_raw_1f6d',
      name: 'Rohwert 1F6D (Kraftstoffdruck?)',
      unit: 'roh',
      category: 'fuel',
      request: '221F6D',
      header: '700',
      decode: { offset: 0, length: 2, scale: 1, add: 0 },
      defaultHz: 2,
      verified: false,
      note: 'Im Forum als "Fuel Pressure High" UND "Fuel Pressure Low" aufgeführt (vermutlich Kopierfehler), ohne Formel. Es wird nur der Rohwert aus den ersten zwei Datenbytes geloggt. Kürzere Antworten pausieren den Wert.',
    },
    {
      id: 'gr_raw_10cd',
      name: 'Rohwert 10CD (Low Fuel Pressure Sensor?)',
      unit: 'roh',
      category: 'fuel',
      request: '2210CD',
      header: '700',
      decode: { offset: 0, length: 2, scale: 1, add: 0 },
      defaultHz: 2,
      verified: false,
      note: 'Blogeintrag 2m.lt nennt "Low Fuel Pressure Sensor" mit dieser Adresse, Formel "???". Nur Rohwert der ersten zwei Datenbytes. Kürzere Antworten pausieren den Wert.',
    },
    {
      id: 'gr_raw_1f87',
      name: 'Rohwert 1F87 (Saugrohrdruck?)',
      unit: 'roh',
      category: 'air',
      request: '221F87',
      header: '700',
      decode: { offset: 0, length: 2, scale: 1, add: 0 },
      defaultHz: 2,
      verified: false,
      note: 'Als "Intake Manifold Absolute Pressure" gelistet, ohne Formel. Nur Rohwert. Kürzere Antworten pausieren den Wert.',
    },
  ],
};

/** Validated through the same gate as user files. Throws if a shipped entry is invalid. */
export function loadGrYarisSensors(): Sensor[] {
  const { accepted, errors } = loadCustomSensors(GR_YARIS_SENSOR_FILE);
  if (errors.length) throw new Error(`GR Yaris sensor table is invalid: ${errors.join('; ')}`);
  return accepted;
}

export const GR_YARIS_SENSORS: Sensor[] = loadGrYarisSensors();
