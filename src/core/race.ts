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
