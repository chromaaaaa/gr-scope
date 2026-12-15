/**
 * Classic Bluetooth (RFCOMM / SPP) transport for ELM327 adapters that are not BLE,
 * for example the white Carista or most cheap "ELM327 Bluetooth" dongles. Android only.
 *
 * The adapter must be paired in the Android Bluetooth settings first (PIN usually 1234 or 0000).
 * The native part only moves bytes; the read-only gate stays in `ElmClient`.
 */
import { PermissionsAndroid, Platform } from 'react-native';
import type { Transport } from '../core/elm327';
import { getRfcomm, type NativeSubscription, type PairedDevice, type RfcommNative } from '../../modules/rfcomm-serial';

export type { PairedDevice };

export const classicSupported = Platform.OS === 'android';

export class ClassicTransport implements Transport {
  private handler: (chunk: string) => void = () => undefined;
  private subs: NativeSubscription[] = [];

  constructor(
    private readonly address: string,
    private readonly native: RfcommNative = getRfcomm(),
    private readonly onLost?: (reason: string) => void,
  ) {}

  setDataHandler(handler: (chunk: string) => void): void {
    this.handler = handler;
  }

  async open(): Promise<void> {
    this.subs.push(this.native.addListener('onData', (e) => this.handler(e.data)));
    this.subs.push(this.native.addListener('onClosed', (e) => this.onLost?.(e.reason)));
    try {
      await this.native.connect(this.address);
    } catch (e) {
      this.removeListeners();
      throw e;
    }
  }

  async close(): Promise<void> {
    this.removeListeners();
    await this.native.disconnect().catch(() => undefined);
  }

  async write(data: string): Promise<void> {
    await this.native.write(data);
  }

  private removeListeners(): void {
    for (const s of this.subs) s.remove();
    this.subs = [];
  }
}

/** Runtime permission for listing paired devices and connecting. */
export async function requestClassicPermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  const api = typeof Platform.Version === 'number' ? Platform.Version : parseInt(String(Platform.Version), 10);
  if (api < 31) return true; // BLUETOOTH is granted at install time before Android 12
  const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT);
  return r === PermissionsAndroid.RESULTS.GRANTED;
}

export async function listPairedAdapters(native: RfcommNative = getRfcomm()): Promise<PairedDevice[]> {
  if (!(await native.isEnabled())) throw new Error('Bluetooth ist ausgeschaltet.');
  return native.pairedDevices();
}
