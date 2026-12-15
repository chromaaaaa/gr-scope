import { describe, expect, it } from 'vitest';
import { decodeValue } from '../catalog';
import { checkCommand } from '../safety';
import { BUILTIN_PROFILES, sanitizeProfile } from '../scheduler';
import { extractPayload } from '../elm327';
import { GR_YARIS_SENSORS } from '../toyota';
import { STANDARD_SENSORS } from '../catalog';

const by = (id: string) => GR_YARIS_SENSORS.find((s) => s.id === id)!;

describe('GR Yaris community sensors', () => {
  it('loads, is all unverified manufacturer data and every request passes the read-only gate', () => {
    expect(GR_YARIS_SENSORS.length).toBeGreaterThan(8);
    for (const s of GR_YARIS_SENSORS) {
      expect(s.source).toBe('manufacturer');
      expect(s.verified).toBe(false);
      expect(s.header).toMatch(/^[0-9A-F]{3}$/);
      expect(checkCommand(s.request).ok).toBe(true);
    }
  });

  it('has unique ids that do not clash with standard sensors', () => {
    const ids = [...GR_YARIS_SENSORS, ...STANDARD_SENSORS].map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('decodes the documented formulas', () => {
    // Accelerator: (A-41)/1.42
    expect(decodeValue(by('gr_accel').decode, [41])).toBeCloseTo(0, 6);
    expect(decodeValue(by('gr_accel').decode, [41 + 142])).toBeCloseTo(100, 6);
    // B+: A/10
    expect(decodeValue(by('gr_bplus').decode, [141])).toBeCloseTo(14.1, 6);
    // Oil pressure: ((A*256)+B)*10/128
    expect(decodeValue(by('gr_oilpress').decode, [0x02, 0x80])).toBeCloseTo((640 * 10) / 128, 6);
    // M/T oil temperature: A + B/256 - 40
    expect(decodeValue(by('gr_transoil').decode, [90, 128])).toBeCloseTo(50.5, 6);
    // Coupling: (A*256+B)/128
    expect(decodeValue(by('gr_coupling').decode, [0x1e, 0x00])).toBeCloseTo(60, 6);
    // Master cylinder: A-80
    expect(decodeValue(by('gr_mastercyl').decode, [130])).toBe(50);
    // Steering: signed 16 bit * 1.5
    expect(decodeValue(by('gr_steer').decode, [0xff, 0xfe])).toBeCloseTo(-3, 6);
    expect(decodeValue(by('gr_steer').decode, [0x00, 0x64])).toBeCloseTo(150, 6);
  });

  it('reads the data bytes after service and two-byte identifier', () => {
    const payload = extractPayload('221059', [[0x62, 0x10, 0x59, 0x78]]);
    expect(decodeValue(by('gr_accel').decode, payload)).toBeCloseTo((0x78 - 41) / 1.42, 6);
  });

  it('returns null for a too-short answer instead of a wrong number', () => {
    expect(decodeValue(by('gr_raw_1f6d').decode, [0x01])).toBeNull();
  });

  it('the Toyota cut profile degrades to the standard one when the sensors are not loaded', () => {
    const profile = BUILTIN_PROFILES.find((p) => p.id === 'cut_gr')!;
    const std = new Map(STANDARD_SENSORS.map((s) => [s.id, s]));
    const withoutToyota = sanitizeProfile(profile.entries, std);
    expect(withoutToyota.entries.map((e) => e.sensorId)).toContain('rpm');
    expect(withoutToyota.dropped.some((d) => d.sensorId === 'gr_accel')).toBe(true);

    const all = new Map([...STANDARD_SENSORS, ...GR_YARIS_SENSORS].map((s) => [s.id, s]));
    expect(sanitizeProfile(profile.entries, all).dropped).toEqual([]);
  });
});
