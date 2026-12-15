/**
 * Pure logic for the race mode screen: shift lights, warning levels, stale data.
 * All limits are starting values the driver can change. None of them comes from
 * Toyota; check them against your own car before relying on them.
 */

export interface RaceLimits {
  /** Shift lights begin to flash/turn red from here. */
  shiftRpm: number;
  /** Last LED lit and the bar flashes. */
  redlineRpm: number;
  coolantWarn: number;
  coolantCrit: number;
  oilWarn: number;
  oilCrit: number;
}

export const DEFAULT_LIMITS: RaceLimits = {
  shiftRpm: 6500,
  redlineRpm: 7000,
  coolantWarn: 105,
  coolantCrit: 112,
  oilWarn: 130,
  oilCrit: 145,
};

export type Level = 'none' | 'ok' | 'warn' | 'crit';

export function level(value: number | null | undefined, warn: number, crit: number): Level {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'none';
  if (value >= crit) return 'crit';
  if (value >= warn) return 'warn';
  return 'ok';
}

export interface ShiftLights {
  /** How many of `segments` are lit (0..segments). */
  lit: number;
  segments: number;
  /** True at or above the redline. */
  flash: boolean;
}

/** The bar starts 2.000 rpm below the shift point and is full at the redline. */
export function shiftLights(rpm: number | null | undefined, limits: RaceLimits, segments = 12): ShiftLights {
  if (rpm === null || rpm === undefined || !Number.isFinite(rpm)) return { lit: 0, segments, flash: false };
  const from = Math.max(limits.shiftRpm - 2000, 0);
  const span = Math.max(limits.redlineRpm - from, 1);
  const lit = Math.min(Math.max(Math.ceil(((rpm - from) / span) * segments), 0), segments);
  return { lit, segments, flash: rpm >= limits.redlineRpm };
}

/** Colour band for LED `index` (0-based): first third green, second amber, last red. */
export function segmentBand(index: number, segments: number): 'ok' | 'warn' | 'crit' {
  const third = segments / 3;
  return index < third ? 'ok' : index < third * 2 ? 'warn' : 'crit';
}

export function isStale(t: number | undefined, now: number, maxAgeMs = 2500): boolean {
  return t === undefined || now - t > maxAgeMs;
}

/** Keep limits sane when the driver adjusts them with the +/- buttons. */
export function adjustShift(limits: RaceLimits, deltaRpm: number): RaceLimits {
  const shiftRpm = Math.min(Math.max(limits.shiftRpm + deltaRpm, 2000), limits.redlineRpm - 100);
  return { ...limits, shiftRpm };
}

/** One screen of the race mode: a big value, two medium ones and three small ones. */
export interface RacePage {
  id: string;
  name: string;
  big: string;
  mids: [string, string];
  smalls: [string, string, string];
}

/** Sensor ids as in the catalog. A value the car does not report shows "–". */
export const RACE_PAGES: RacePage[] = [
  { id: 'drive', name: 'Fahren', big: 'rpm', mids: ['boost', 'speed'], smalls: ['coolant', 'oil_temp', 'iat'] },
  { id: 'cut', name: 'Motor', big: 'rpm', mids: ['boost', 'throttle'], smalls: ['timing', 'load', 'maf'] },
  { id: 'temps', name: 'Temp.', big: 'coolant', mids: ['oil_temp', 'iat'], smalls: ['gr_transoil', 'cat_b1s1', 'ambient'] },
];

export interface RaceAlert {
  id: string;
  text: string;
}

/** Critical readings that deserve a banner. Only values that are present and fresh count. */
export function raceAlerts(live: Record<string, number | undefined>, limits: RaceLimits): RaceAlert[] {
  const out: RaceAlert[] = [];
  const r = (v: number) => Math.round(v);
  if (level(live.coolant, limits.coolantWarn, limits.coolantCrit) === 'crit') out.push({ id: 'coolant', text: `Kühlmittel ${r(live.coolant!)}°` });
  if (level(live.oil_temp, limits.oilWarn, limits.oilCrit) === 'crit') out.push({ id: 'oil', text: `Öl ${r(live.oil_temp!)}°` });
  return out;
}

/** Screen darkening for night driving: 0 = off. Values are the opacity of a black layer. */
export const DIM_STEPS = [0, 0.4, 0.65] as const;
export const nextDim = (step: number): number => (step + 1) % DIM_STEPS.length;

/** Short names for the race screen, where space is tight. Anything not listed falls back to the catalog name. */
export const RACE_LABELS: Record<string, { name: string; unit: string }> = {
  rpm: { name: 'Drehzahl', unit: 'U/min' },
  boost: { name: 'Ladedruck', unit: 'bar' },
  speed: { name: 'Tempo', unit: 'km/h' },
  throttle: { name: 'Gas', unit: '%' },
  coolant: { name: 'Kühlmittel', unit: '°C' },
  oil_temp: { name: 'Öl', unit: '°C' },
  iat: { name: 'Ansaugluft', unit: '°C' },
  timing: { name: 'Zündwinkel', unit: '°' },
  load: { name: 'Last', unit: '%' },
  maf: { name: 'Luftmasse', unit: 'g/s' },
  gr_transoil: { name: 'Getriebeöl', unit: '°C' },
  cat_b1s1: { name: 'Kat', unit: '°C' },
  ambient: { name: 'Außen', unit: '°C' },
};
