/**
 * Browser transports (Chrome / Edge): Web Serial and Web Bluetooth.
 *
 * - Web Serial reaches an ELM327 that Windows exposes as a COM port. A classic Bluetooth adapter
 *   (white Carista, most cheap dongles) shows up there once it is paired in the Windows settings,
 *   and a USB adapter shows up directly.
 * - Web Bluetooth reaches BLE adapters only.
 *
 * Both only move bytes. The read-only gate stays in `ElmClient`. Nothing here touches React Native,
 * so the file can be tested with fake ports.
 */
import type { Transport } from '../core/elm327';

// ---- minimal structural types (the DOM lib in this project does not ship Web Serial / Web Bluetooth) ----

export interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

interface GattCharacteristicLike {
  uuid: string;
  properties: {
    notify: boolean;
    indicate: boolean;
    write: boolean;
    writeWithoutResponse: boolean;
  };
  startNotifications(): Promise<GattCharacteristicLike>;
  stopNotifications(): Promise<GattCharacteristicLike>;
  addEventListener(type: 'characteristicvaluechanged', l: (ev: { target: { value?: DataView } }) => void): void;
  removeEventListener(type: 'characteristicvaluechanged', l: (ev: { target: { value?: DataView } }) => void): void;
  writeValueWithResponse(value: BufferSource): Promise<void>;
  writeValueWithoutResponse(value: BufferSource): Promise<void>;
}

interface GattServiceLike {
  uuid: string;
  getCharacteristics(): Promise<GattCharacteristicLike[]>;
}

export interface BleDeviceLike {
  id: string;
  name?: string;
  gatt?: {
    connected: boolean;
    connect(): Promise<{ getPrimaryServices(): Promise<GattServiceLike[]> }>;
    disconnect(): void;
  };
  addEventListener(type: 'gattserverdisconnected', l: () => void): void;
  removeEventListener(type: 'gattserverdisconnected', l: () => void): void;
}

interface NavigatorWithDevices {
  serial?: { requestPort(options?: unknown): Promise<SerialPortLike> };
  bluetooth?: {
    requestDevice(options: { acceptAllDevices: boolean; optionalServices: Array<number | string> }): Promise<BleDeviceLike>;
  };
}

const nav = (): NavigatorWithDevices | undefined =>
  typeof navigator === 'undefined' ? undefined : (navigator as unknown as NavigatorWithDevices);

export const webSerialSupported = (): boolean => !!nav()?.serial;
export const webBluetoothSupported = (): boolean => !!nav()?.bluetooth;

/** Must be called from a click handler: the browser shows its own device chooser. */
export async function chooseSerialPort(): Promise<SerialPortLike> {
  const serial = nav()?.serial;
  if (!serial) throw new Error('Dieser Browser kann keine seriellen Anschlüsse nutzen. Bitte Chrome oder Edge verwenden.');
  return serial.requestPort();
}

// ---- Web Serial -----------------------------------------------------------------------------------------

/** Bytes <-> text without any re-encoding: ELM327 talks plain ASCII, and 1 byte = 1 char keeps it lossless. */
const bytesToText = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
};
const textToBytes = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
};

export class WebSerialTransport implements Transport {
  private handler: (chunk: string) => void = () => undefined;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private pump: Promise<void> | null = null;
  private closing = false;

  /**
   * @param baudRate only matters for USB adapters (usually 38400, sometimes 115200 or 9600);
   *                 a Bluetooth COM port ignores it.
   */
  constructor(
    private readonly port: SerialPortLike,
    private readonly baudRate = 38400,
    private readonly onLost?: (reason: string) => void,
  ) {}

  setDataHandler(handler: (chunk: string) => void): void {
    this.handler = handler;
  }

  async open(): Promise<void> {
    this.closing = false;
    try {
      await this.port.open({ baudRate: this.baudRate });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(
        `Anschluss konnte nicht geöffnet werden (${msg}). Ist er schon in einem anderen Programm oder Tab offen? ` +
          'Bei Bluetooth: ist der Adapter in Windows gekoppelt und die Zündung an?',
      );
    }
    if (!this.port.readable || !this.port.writable) throw new Error('Der Anschluss meldet keinen Datenstrom.');
    this.reader = this.port.readable.getReader();
    this.writer = this.port.writable.getWriter();
    this.pump = this.readLoop(this.reader);
  }

  private async readLoop(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.length) this.handler(bytesToText(value));
      }
      if (!this.closing) this.onLost?.('Verbindung zum Adapter beendet');
    } catch (e) {
      if (!this.closing) this.onLost?.(e instanceof Error ? e.message : String(e));
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    try {
      await this.reader?.cancel();
    } catch {
      /* already gone */
    }
    await this.pump?.catch(() => undefined);
    try {
      this.reader?.releaseLock();
    } catch {
      /* ignore */
    }
    try {
      this.writer?.releaseLock();
    } catch {
      /* ignore */
    }
    this.reader = null;
    this.writer = null;
    this.pump = null;
    await this.port.close().catch(() => undefined);
  }

  async write(data: string): Promise<void> {
    if (!this.writer) throw new Error('Adapter nicht verbunden');
    await this.writer.write(textToBytes(data));
  }
}

// ---- Web Bluetooth (BLE) ---------------------------------------------------------------------------------

const short = (uuid: string) => uuid.toLowerCase().replace(/^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/, '$1');

/** Web Bluetooth only exposes services that are listed before the chooser opens. */
export const BLE_SERVICES: Array<number | string> = [0xfff0, 0xffe0, 'e7810a71-73ae-499d-8c15-faa9aef0c3f2'];

const KNOWN_PAIRS: Array<{ service: string; notify: string; write: string }> = [
  { service: 'fff0', notify: 'fff1', write: 'fff2' },
  { service: 'ffe0', notify: 'ffe1', write: 'ffe1' },
  {
    service: 'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
    notify: 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f',
    write: 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f',
  },
];

/** Must be called from a click handler. */
export async function chooseBleDevice(): Promise<BleDeviceLike> {
  const bt = nav()?.bluetooth;
  if (!bt) throw new Error('Dieser Browser kann kein Bluetooth LE nutzen. Bitte Chrome oder Edge verwenden.');
  return bt.requestDevice({ acceptAllDevices: true, optionalServices: BLE_SERVICES });
}

export class WebBleTransport implements Transport {
  private handler: (chunk: string) => void = () => undefined;
  private notifyChar: GattCharacteristicLike | null = null;
  private writeChar: GattCharacteristicLike | null = null;
  private closing = false;

  constructor(private readonly device: BleDeviceLike, private readonly onLost?: (reason: string) => void) {}

  setDataHandler(handler: (chunk: string) => void): void {
    this.handler = handler;
  }

  private readonly onValue = (ev: { target: { value?: DataView } }) => {
    const v = ev.target.value;
    if (!v) return;
    this.handler(bytesToText(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)));
  };

  private readonly onDisconnected = () => {
    if (!this.closing) this.onLost?.('Verbindung zum Adapter verloren');
  };

  async open(): Promise<void> {
    this.closing = false;
    const gatt = this.device.gatt;
    if (!gatt) throw new Error('Das Gerät bietet keine GATT-Verbindung.');
    this.device.addEventListener('gattserverdisconnected', this.onDisconnected);
    try {
      const server = await gatt.connect();
      const services = await server.getPrimaryServices();
      const all: Array<{ service: string; c: GattCharacteristicLike }> = [];
      for (const s of services) for (const c of await s.getCharacteristics()) all.push({ service: short(s.uuid), c });

      const isNotify = (c: GattCharacteristicLike) => c.properties.notify || c.properties.indicate;
      const isWrite = (c: GattCharacteristicLike) => c.properties.write || c.properties.writeWithoutResponse;
      let notify: GattCharacteristicLike | undefined;
      let write: GattCharacteristicLike | undefined;
      for (const p of KNOWN_PAIRS) {
        const n = all.find((x) => x.service === p.service && short(x.c.uuid) === p.notify && isNotify(x.c));
        const w = all.find((x) => x.service === p.service && short(x.c.uuid) === p.write && isWrite(x.c));
        if (n && w) {
          notify = n.c;
          write = w.c;
          break;
        }
      }
      if (!notify || !write) {
        const listing = all.map((x) => `${x.service}/${short(x.c.uuid)}`).join(', ');
        throw new Error(
          `Keine passende serielle Schnittstelle gefunden (${listing || 'nichts'}). ` +
            'Der Browser sieht nur bekannte Dienste. Ist es ein klassischer Bluetooth-Adapter, bitte per COM-Port verbinden.',
        );
      }
      this.notifyChar = notify;
      this.writeChar = write;
      notify.addEventListener('characteristicvaluechanged', this.onValue);
      await notify.startNotifications();
    } catch (e) {
      this.device.removeEventListener('gattserverdisconnected', this.onDisconnected);
      if (gatt.connected) gatt.disconnect();
      throw e;
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    this.device.removeEventListener('gattserverdisconnected', this.onDisconnected);
    if (this.notifyChar) {
      this.notifyChar.removeEventListener('characteristicvaluechanged', this.onValue);
      await this.notifyChar.stopNotifications().catch(() => undefined);
    }
    this.notifyChar = null;
    this.writeChar = null;
    if (this.device.gatt?.connected) this.device.gatt.disconnect();
  }

  async write(data: string): Promise<void> {
    const c = this.writeChar;
    if (!c) throw new Error('Adapter nicht verbunden');
    const bytes = textToBytes(data);
    for (let i = 0; i < bytes.length; i += 20) {
      const part = bytes.slice(i, i + 20);
      if (c.properties.writeWithoutResponse) await c.writeValueWithoutResponse(part);
      else await c.writeValueWithResponse(part);
    }
  }
}
