import { describe, expect, it, vi } from 'vitest';

// The transport imports react-native and the Expo module wrapper; neither exists in a plain Node run.
vi.mock('react-native', () => ({ PermissionsAndroid: {}, Platform: { OS: 'android', Version: 34 } }));
vi.mock('expo', () => ({ requireNativeModule: () => ({}) }));

import { ClassicTransport, listPairedAdapters } from '../../ble/classicTransport';
import type { RfcommNative } from '../../../modules/rfcomm-serial';
import { STANDARD_SENSORS } from '../catalog';
import { ElmClient } from '../elm327';
import { Session } from '../session';
import { SimulatedElm } from './support/simulator';

/** A stand-in for the Kotlin module that is wired to the simulated adapter. */
function fakeNative(sim: SimulatedElm, opts: { failConnect?: boolean } = {}) {
  const listeners: Record<string, Array<(e: never) => void>> = { onData: [], onClosed: [] };
  const removed: string[] = [];
  const written: string[] = [];
  let connected: string | null = null;
  const native: RfcommNative = {
    isEnabled: async () => true,
    pairedDevices: async () => [
      { address: 'AA:BB:CC:DD:EE:FF', name: 'OBDII' },
      { address: '11:22:33:44:55:66', name: 'Carista' },
    ],
    connect: async (address) => {
      if (opts.failConnect) throw new Error('Verbindung zum Adapter fehlgeschlagen');
      connected = address;
      await sim.open();
      sim.setDataHandler((chunk) => listeners.onData.forEach((l) => l({ data: chunk } as never)));
    },
    write: async (data) => {
      written.push(data);
      await sim.write(data);
    },
    disconnect: async () => {
      connected = null;
    },
    addListener: ((event: string, l: (e: never) => void) => {
      listeners[event].push(l);
      return { remove: () => removed.push(event) };
    }) as RfcommNative['addListener'],
  };
  return { native, listeners, removed, written, connectedTo: () => connected };
}

describe('classic Bluetooth transport', () => {
  it('lists paired adapters', async () => {
    const { native } = fakeNative(new SimulatedElm({ latencyMs: 0 }));
    expect((await listPairedAdapters(native)).map((d) => d.name)).toEqual(['OBDII', 'Carista']);
  });

  it('refuses to list when Bluetooth is off', async () => {
    const { native } = fakeNative(new SimulatedElm({ latencyMs: 0 }));
    native.isEnabled = async () => false;
    await expect(listPairedAdapters(native)).rejects.toThrow(/ausgeschaltet/);
  });

  it('carries a full session: init, discovery, sensor values, diagnostics', async () => {
    const sim = new SimulatedElm({ latencyMs: 0 });
    const f = fakeNative(sim);
    const transport = new ClassicTransport('11:22:33:44:55:66', f.native);
    const session = new Session(new ElmClient(transport), STANDARD_SENSORS);
    const seen = new Set<string>();
    session.onSample((s) => seen.add(s.sensorId));
    await session.start([
      { sensorId: 'rpm', hz: 10 },
      { sensorId: 'speed', hz: 10 },
    ]);
    await new Promise((r) => setTimeout(r, 200));
    const diag = await session.readDiagnostics();
    await session.stop();

    expect(f.connectedTo()).toBeNull(); // disconnected on stop
    expect(seen.has('rpm') && seen.has('speed')).toBe(true);
    expect(diag.pending?.[0].code).toBe('P0171');
    expect(diag.vin).toBe('SIMULIERT00000001');
    // Only read requests went over the link.
    const sent = f.written.map((w) => w.trim().toUpperCase());
    expect(sent.every((c) => c.startsWith('AT') || /^(01|03|07|09|0A)/.test(c))).toBe(true);
    expect(f.removed.sort()).toEqual(['onClosed', 'onData']);
  });

  it('removes its listeners and reports the error when connecting fails', async () => {
    const f = fakeNative(new SimulatedElm({ latencyMs: 0 }), { failConnect: true });
    const transport = new ClassicTransport('AA:BB:CC:DD:EE:FF', f.native);
    await expect(transport.open()).rejects.toThrow(/fehlgeschlagen/);
    expect(f.removed.sort()).toEqual(['onClosed', 'onData']);
  });

  it('tells the caller when the link drops', async () => {
    const f = fakeNative(new SimulatedElm({ latencyMs: 0 }));
    const lost = vi.fn();
    const transport = new ClassicTransport('AA:BB:CC:DD:EE:FF', f.native, lost);
    await transport.open();
    f.listeners.onClosed.forEach((l) => l({ reason: 'Verbindung zum Adapter verloren' } as never));
    expect(lost).toHaveBeenCalledWith('Verbindung zum Adapter verloren');
  });
});
