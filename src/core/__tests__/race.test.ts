import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS, adjustShift, isStale, level, segmentBand, shiftLights } from '../race';

describe('race mode logic', () => {
  it('lights no segments below the start and all at the redline', () => {
    expect(shiftLights(3000, DEFAULT_LIMITS)).toEqual({ lit: 0, segments: 12, flash: false });
    expect(shiftLights(7000, DEFAULT_LIMITS)).toEqual({ lit: 12, segments: 12, flash: true });
    expect(shiftLights(7600, DEFAULT_LIMITS).lit).toBe(12);
  });

  it('lights segments progressively between the start and the redline', () => {
    const a = shiftLights(5000, DEFAULT_LIMITS).lit;
    const b = shiftLights(6000, DEFAULT_LIMITS).lit;
    const c = shiftLights(6900, DEFAULT_LIMITS).lit;
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
    expect(shiftLights(6900, DEFAULT_LIMITS).flash).toBe(false);
  });

  it('handles missing rpm', () => {
    expect(shiftLights(undefined, DEFAULT_LIMITS).lit).toBe(0);
    expect(shiftLights(NaN, DEFAULT_LIMITS).flash).toBe(false);
  });

  it('colours the bar green, amber, red', () => {
    expect([0, 4, 8, 11].map((i) => segmentBand(i, 12))).toEqual(['ok', 'warn', 'crit', 'crit']);
  });

  it('classifies temperatures', () => {
    expect(level(90, 105, 112)).toBe('ok');
    expect(level(105, 105, 112)).toBe('warn');
    expect(level(112, 105, 112)).toBe('crit');
    expect(level(undefined, 105, 112)).toBe('none');
  });

  it('detects stale data', () => {
    expect(isStale(1000, 2000)).toBe(false);
    expect(isStale(1000, 4000)).toBe(true);
    expect(isStale(undefined, 4000)).toBe(true);
  });

  it('keeps the shift point inside sane bounds', () => {
    expect(adjustShift(DEFAULT_LIMITS, 100).shiftRpm).toBe(6600);
    expect(adjustShift(DEFAULT_LIMITS, 5000).shiftRpm).toBe(6900);
    expect(adjustShift(DEFAULT_LIMITS, -9000).shiftRpm).toBe(2000);
  });
});
