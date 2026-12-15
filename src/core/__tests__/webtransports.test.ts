import { describe, expect, it, vi } from 'vitest';

import { ElmClient } from '../elm327';
import { Session } from '../session';
import { STANDARD_SENSORS } from '../catalog';
import { SimulatedElm } from './support/simulator';
import { WebBleTransport, WebSerialTransport, type BleDeviceLike, type SerialPortLike } from '../../ble/webTransports';

/** A serial port whose far end is the simulated adapter. Chunks are split on purpose to test reassembly. */
function fakePort(sim: SimulatedElm, opts: { failOpen?: boolean } = {}) {
  const sent: string[] = [];
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  let opened = false;
  let closed = false;
  const enc = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const port: SerialPortLike = {
    open: async () => {
      if (opts.failOpen) throw new Error('Access denied');
      opened = true;
      await sim.open();
      sim.setDataHandler((chunk) => {
        const mid = Math.ceil(chunk.length / 2);
        ctl.enqueue(enc(chunk.slice(0, mid)));
        if (chunk.length > mid) ctl.enqueue(enc(chunk.slice(mid)));
      });
    },
    close: async () => {
      closed = true;
    },
    readable: new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) }),
    writable: new WritableStream<Uint8Array>({
      write: async (bytes) => {
        const text = String.fromCharCode(...bytes);
        sent.push(text);
        await sim.write(text);
      },
    }),
  };
  return { port, sent, state: () => ({ opened, closed }), end: () => ctl.close(), fail: (e: Error) => ctl.error(e) };
}

describe('Web Serial transport', () => {
  it('runs a full session and diagnostics over a (fake) COM port, sending only reads', async () => {
    const f = fakePort(new SimulatedElm({ latencyMs: 0 }));
    const session = new Session(new ElmClient(new WebSerialTransport(f.port, 38400)), STANDARD_SENSORS);
    const seen = new Set<string>();
    session.onSample((s) => seen.add(s.sensorId));
    await session.start([
      { sensorId: 'rpm', hz: 10 },
      { sensorId: 'speed', hz: 10 },
    ]);
    await new Promise((r) => setTimeout(r, 200));
    const diag = await session.readDiagnostics();
    await session.stop();

    expect(seen.has('rpm') && seen.has('speed')).toBe(true);
    expect(diag.pending?.[0].code).toBe('P0171');
    const cmds = f.sent.map((s) => s.trim().toUpperCase());
    expect(cmds.every((c) => c.startsWith('AT') || /^(01|03|07|09|0A)/.test(c))).toBe(true);
    expect(f.state().closed).toBe(true);
  });

  it('gives a helpful message when the port cannot be opened', async () => {
    const f = fakePort(new SimulatedElm({ latencyMs: 0 }), { failOpen: true });
    await expect(new WebSerialTransport(f.port).open()).rejects.toThrow(/gekoppelt/);
  });

  it('reports a lost link, but not a deliberate close', async () => {
    const lost = vi.fn();
    const a = fakePort(new SimulatedElm({ latencyMs: 0 }));
    const t = new WebSerialTransport(a.port, 38400, lost);
    await t.open();
    a.end();
    await new Promise((r) => setTimeout(r, 20));
    expect(lost).toHaveBeenCalledTimes(1);

    const lost2 = vi.fn();
    const b = fakePort(new SimulatedElm({ latencyMs: 0 }));
    const t2 = new WebSerialTransport(b.port, 38400, lost2);
    await t2.open();
    await t2.close();
    expect(lost2).not.toHaveBeenCalled();
  });
});

describe('Web Bluetooth transport', () => {
  function fakeDevice(sim: SimulatedElm, uuids: { service: string; notify: string; write: string }) {
    const written: string[] = [];
    const listeners: Array<(ev: { target: { value?: DataView } }) => void> = [];
    let connected = false;
    const props = { notify: true, indicate: false, write: true, writeWithoutResponse: true };
    const notify = {
      uuid: uuids.notify,
      properties: props,
      startNotifications: async () => notify,
      stopNotifications: async () => notify,
      addEventListener: (_t: string, l: (ev: { target: { value?: DataView } }) => void) => void listeners.push(l),
      removeEventListener: () => undefined,
      writeValueWithResponse: async () => undefined,
      writeValueWithoutResponse: async () => undefined,
    };
    const write =
      uuids.write === uuids.notify
        ? notify
        : {
            ...notify,
            uuid: uuids.write,
            writeValueWithoutResponse: async (v: BufferSource) => {
              const text = String.fromCharCode(...new Uint8Array(v as ArrayBuffer));
              written.push(text);
              await sim.write(text);
            },
          };
    const device: BleDeviceLike = {
      id: 'x',
      name: 'ELM',
      gatt: {
        get connected() {
          return connected;
        },
        connect: async () => {
          connected = true;
          await sim.open();
          sim.setDataHandler((chunk) => {
            const bytes = Uint8Array.from(chunk, (c) => c.charCodeAt(0));
            listeners.forEach((l) => l({ target: { value: new DataView(bytes.buffer) } }));
          });
          return { getPrimaryServices: async () => [{ uuid: uuids.service, getCharacteristics: async () => [notify, write] }] };
        },
        disconnect: () => {
          connected = false;
        },
      } as BleDeviceLike['gatt'],
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    return { device, written };
  }

  it('finds the fff0/fff1/fff2 characteristics and talks to the simulator', async () => {
    const sim = new SimulatedElm({ latencyMs: 0 });
    const f = fakeDevice(sim, {
      service: '0000fff0-0000-1000-8000-00805f9b34fb',
      notify: '0000fff1-0000-1000-8000-00805f9b34fb',
      write: '0000fff2-0000-1000-8000-00805f9b34fb',
    });
    const client = new ElmClient(new WebBleTransport(f.device));
    const session = new Session(client, STANDARD_SENSORS);
    const seen = new Set<string>();
    session.onSample((s) => seen.add(s.sensorId));
    await session.start([{ sensorId: 'rpm', hz: 10 }]);
    await new Promise((r) => setTimeout(r, 150));
    await session.stop();
    expect(seen.has('rpm')).toBe(true);
    expect(f.written.length).toBeGreaterThan(0);
  });

  it('explains when no known serial service exists', async () => {
    const f = fakeDevice(new SimulatedElm({ latencyMs: 0 }), { service: '1234', notify: 'aaaa', write: 'bbbb' });
    await expect(new WebBleTransport(f.device).open()).rejects.toThrow(/COM-Port/);
  });
});
