/**
 * Bluetooth LE transport for ELM327-style OBD adapters.
 *
 * Almost every BLE OBD dongle exposes one notify characteristic (adapter ->
 * phone) and one write characteristic (phone -> adapter), but the UUIDs differ
 * between makers. We try known UUID pairs first and otherwise fall back to the
 * first notifiable + writable characteristics we find.
 *
 * NOTE: this file cannot be exercised without a real adapter. Expect to
 * adjust the UUID preferences after the first test with your own dongle.
 */
import { Buffer } from 'buffer';
import { PermissionsAndroid, Platform } from 'react-native';
import { BleManager, type Characteristic, type Device, type Subscription } from 'react-native-ble-plx';
import type { Transport } from '../core/elm327';

const KNOWN_PAIRS: Array<{ service: string; notify: string; write: string }> = [
  { service: 'fff0', notify: 'fff1', write: 'fff2' }, // many ELM327 BLE clones, OBDLink-style
  { service: 'ffe0', notify: 'ffe1', write: 'ffe1' }, // HM-10 style serial modules
  { service: 'e7810a71-73ae-499d-8c15-faa9aef0c3f2', notify: 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f', write: 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f' },
];

const short = (uuid: string) => uuid.toLowerCase().replace(/^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/, '$1');

export async function requestBlePermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const api = typeof Platform.Version === 'number' ? Platform.Version : parseInt(String(Platform.Version), 10);
  const wanted =
    api >= 31
      ? [PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN, PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT]
      : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];
  const result = await PermissionsAndroid.requestMultiple(wanted);
  return wanted.every((p) => result[p] === PermissionsAndroid.RESULTS.GRANTED);
}

export interface FoundAdapter {
  id: string;
  name: string;
  rssi: number | null;
}

/** Scan for nearby BLE devices for `durationMs`; resolves with everything that has a name. */
export function scanForAdapters(
  manager: BleManager,
  onUpdate: (found: FoundAdapter[]) => void,
  durationMs = 8000,
): Promise<FoundAdapter[]> {
  return new Promise((resolve, reject) => {
    const found = new Map<string, FoundAdapter>();
    manager.startDeviceScan(null, { allowDuplicates: false }, (error, device) => {
      if (error) {
        manager.stopDeviceScan();
        reject(error);
        return;
      }
      const name = device?.name ?? device?.localName;
      if (device && name) {
        found.set(device.id, { id: device.id, name, rssi: device.rssi });
        onUpdate([...found.values()]);
      }
    });
    setTimeout(() => {
      manager.stopDeviceScan();
      resolve([...found.values()]);
    }, durationMs);
  });
}

export class BleTransport implements Transport {
  private device: Device | null = null;
  private subscription: Subscription | null = null;
  private writeChar: Characteristic | null = null;
  private handler: (chunk: string) => void = () => undefined;

  constructor(private readonly manager: BleManager, private readonly deviceId: string) {}

  setDataHandler(handler: (chunk: string) => void): void {
    this.handler = handler;
  }

  async open(): Promise<void> {
    const device = await this.manager.connectToDevice(this.deviceId, { timeout: 10000 });
    this.device = await device.discoverAllServicesAndCharacteristics();

    const { notify, write } = await this.pickCharacteristics(this.device);
    this.writeChar = write;
    this.subscription = notify.monitor((error, c) => {
      if (error || !c?.value) return;
      this.handler(Buffer.from(c.value, 'base64').toString('latin1'));
    });
  }

  async close(): Promise<void> {
    this.subscription?.remove();
    this.subscription = null;
    this.writeChar = null;
    if (this.device) {
      await this.manager.cancelDeviceConnection(this.device.id).catch(() => undefined);
      this.device = null;
    }
  }

  async write(data: string): Promise<void> {
    const c = this.writeChar;
    if (!c) throw new Error('BLE adapter not connected');
    const bytes = Buffer.from(data, 'latin1');
    // 20 bytes fits the default ATT payload everywhere; our commands are far shorter anyway.
    for (let i = 0; i < bytes.length; i += 20) {
      const part = Buffer.from(bytes.subarray(i, i + 20)).toString('base64');
      if (c.isWritableWithoutResponse) await c.writeWithoutResponse(part);
      else await c.writeWithResponse(part);
    }
  }

  private async pickCharacteristics(device: Device): Promise<{ notify: Characteristic; write: Characteristic }> {
    const services = await device.services();
    const all: Array<{ service: string; c: Characteristic }> = [];
    for (const s of services) {
      for (const c of await s.characteristics()) all.push({ service: short(s.uuid), c });
    }
    const isNotify = (c: Characteristic) => c.isNotifiable || c.isIndicatable;
    const isWrite = (c: Characteristic) => c.isWritableWithResponse || c.isWritableWithoutResponse;

    for (const pair of KNOWN_PAIRS) {
      const notify = all.find((x) => x.service === pair.service && short(x.c.uuid) === pair.notify && isNotify(x.c));
      const write = all.find((x) => x.service === pair.service && short(x.c.uuid) === pair.write && isWrite(x.c));
      if (notify && write) return { notify: notify.c, write: write.c };
    }
    // Fallback: first notifiable and first writable characteristic outside the generic GATT services.
    const usable = all.filter((x) => !['1800', '1801', '180a'].includes(x.service));
    const notify = usable.find((x) => isNotify(x.c));
    const write = usable.find((x) => isWrite(x.c));
    if (!notify || !write) {
      const listing = all.map((x) => `${x.service}/${short(x.c.uuid)}`).join(', ');
      throw new Error(`No usable serial characteristics found on this device (${listing || 'none'})`);
    }
    return { notify: notify.c, write: write.c };
  }
}

let manager: BleManager | null = null;
/** Created lazily: constructing it in Expo Go would crash at import time. */
export function getBleManager(): BleManager {
  if (!manager) manager = new BleManager();
  return manager;
}
