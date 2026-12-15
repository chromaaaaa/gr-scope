import { describe, expect, it } from 'vitest';
import {
  ElmClient,
  ElmError,
  assertNoAdapterError,
  cleanLines,
  extractPayload,
  parseHexFrames,
  type Transport,
} from '../elm327';
import { decodeValue, SENSOR_BY_ID } from '../catalog';
import { BlockedCommandError } from '../safety';
import { SimulatedElm } from './support/simulator';
import { parseSupportedPids } from '../session';

describe('response parsing', () => {
  it('cleans prompt, echo and SEARCHING noise', () => {
    expect(cleanLines('010C\rSEARCHING...\r41 0C 1A F8\r\r>', '010C')).toEqual(['41 0C 1A F8']);
  });

  it('parses single frames with and without spaces', () => {
    expect(parseHexFrames(['41 0C 1A F8'])).toEqual([[0x41, 0x0c, 0x1a, 0xf8]]);
    expect(parseHexFrames(['410C1AF8'])).toEqual([[0x41, 0x0c, 0x1a, 0xf8]]);
  });

  it('parses several ECUs answering', () => {
    expect(parseHexFrames(['410C1AF8', '410C1AF9']).length).toBe(2);
  });

  it('reassembles ISO-TP multi-frame answers and trims padding', () => {
    // 0x0A bytes announced, 3 padding bytes follow
    const frames = parseHexFrames(['00A', '0: 49 02 01 57 41 55', '1: 5A 5A 5A 00 00 00']);
    expect(frames).toEqual([[0x49, 0x02, 0x01, 0x57, 0x41, 0x55, 0x5a, 0x5a, 0x5a, 0x00]]);
  });

  it('reports adapter errors', () => {
    expect(() => assertNoAdapterError(['NO DATA'])).toThrowError(ElmError);
    expect(() => assertNoAdapterError(['UNABLE TO CONNECT'])).toThrowError(/UNABLE/);
    expect(() => assertNoAdapterError(['CAN ERROR'])).toThrowError(ElmError);
    expect(() => assertNoAdapterError(['41 0C 00 00'])).not.toThrow();
  });

  it('extracts payloads per service', () => {
    expect(extractPayload('010C', [[0x41, 0x0c, 0x1a, 0xf8]])).toEqual([0x1a, 0xf8]);
    expect(extractPayload('22F40C', [[0x62, 0xf4, 0x0c, 0x01, 0x02]])).toEqual([0x01, 0x02]);
    expect(extractPayload('2101', [[0x61, 0x01, 0x55]])).toEqual([0x55]);
  });

  it('raises a negative response with its code', () => {
    try {
      extractPayload('22F40C', [[0x7f, 0x22, 0x31]]);
      expect.unreachable();
    } catch (e) {
      expect((e as ElmError).code).toBe('negative_response');
      expect((e as ElmError).nrc).toBe(0x31);
    }
  });
});

describe('decoding the catalog', () => {
  const dec = (id: string, bytes: number[]) => decodeValue(SENSOR_BY_ID.get(id)!.decode, bytes);

  it('matches the SAE J1979 formulas', () => {
    expect(dec('rpm', [0x1a, 0xf8])).toBe(1726); // (256*26+248)/4
    expect(dec('coolant', [0x7b])).toBe(83);
    expect(dec('speed', [0x40])).toBe(64);
    expect(dec('map', [0xb4])).toBe(180);
    expect(dec('timing', [0x90])).toBe(8); // 144/2 - 64
    expect(dec('stft', [0x80])).toBeCloseTo(0, 5);
    expect(dec('stft', [0xff])).toBeCloseTo(99.2, 1);
    expect(dec('throttle', [0xff])).toBeCloseTo(100, 5);
    expect(dec('battery', [0x37, 0x2c])).toBeCloseTo(14.124, 3);
    expect(dec('maf', [0x03, 0xe8])).toBe(10);
    expect(dec('oil_temp', [0x5a])).toBe(50);
  });

  it('returns null for short answers', () => {
    expect(dec('rpm', [0x1a])).toBeNull();
  });

  it('decodes the supported-PID bitmask', () => {
    // BE 3F A8 13: first byte 1011 1110 => PIDs 01,03..07; second byte => 0B..10
    const pids = parseSupportedPids(0x00, [0xbe, 0x3f, 0xa8, 0x13]);
    expect(pids).toContain(0x01);
    expect(pids).toContain(0x0c);
    expect(pids).toContain(0x0d);
    expect(pids).not.toContain(0x02);
    expect(pids).toContain(0x20); // last bit set => next range exists
  });
});

describe('ElmClient with the simulator', () => {
  const makeClient = () => {
    const sim = new SimulatedElm({ latencyMs: 0 });
    return { sim, elm: new ElmClient(sim) };
  };

  it('initialises and answers an rpm request', async () => {
    const { elm } = makeClient();
    await elm.connect();
    const payload = await elm.query('010C');
    const rpm = decodeValue(SENSOR_BY_ID.get('rpm')!.decode, payload)!;
    expect(rpm).toBeGreaterThan(500);
    expect(rpm).toBeLessThan(7000);
  });

  it('asks the adapter for a single reply on live data, but not on other services', async () => {
    const { sim, elm } = makeClient();
    await elm.connect();
    await elm.query('010C');
    await elm.query('0902');
    expect(sim.received).toContain('010C1');
    expect(sim.received).toContain('0902');
    expect(sim.received).not.toContain('09021');
  });

  it('falls back to plain requests when the adapter does not know the reply-count digit', async () => {
    const sim = new SimulatedElm({ latencyMs: 0 });
    sim.acceptsReplyCount = false;
    const elm = new ElmClient(sim);
    await elm.connect();
    const payload = await elm.query('010C');
    expect(payload.length).toBe(2);
    await elm.query('010D');
    const live = sim.received.filter((l) => l.startsWith('010'));
    expect(live).toEqual(['010C1', '010C', '010D']); // tried once, then never again
  });

  it('reports NO DATA for unsupported PIDs', async () => {
    const { elm } = makeClient();
    await elm.connect();
    await expect(elm.query('0146')).rejects.toMatchObject({ code: 'no_data' });
  });

  it('refuses to send a blocked command and never touches the transport', async () => {
    const { sim, elm } = makeClient();
    await elm.connect();
    const before = sim.received.length;
    await expect(elm.send('04')).rejects.toBeInstanceOf(BlockedCommandError);
    await expect(elm.send('2EF19001')).rejects.toBeInstanceOf(BlockedCommandError);
    expect(sim.received.length).toBe(before);
  });

  it('serialises concurrent queries', async () => {
    const sim = new SimulatedElm({ latencyMs: 2 });
    const elm = new ElmClient(sim);
    await elm.connect();
    const results = await Promise.all([elm.query('010C'), elm.query('010D'), elm.query('0105')]);
    expect(results.map((r) => r.length)).toEqual([2, 1, 1]);
  });

  it('times out when the adapter stays silent', async () => {
    const silent: Transport = {
      async open() {},
      async close() {},
      async write() {},
      setDataHandler() {},
    };
    const elm = new ElmClient(silent, { defaultTimeoutMs: 30 });
    await expect(elm.send('ATZ', 30)).rejects.toMatchObject({ code: 'timeout' });
  });
});
