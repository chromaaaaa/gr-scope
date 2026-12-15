/**
 * Web stand-in for `bleTransport.ts`. The native BLE library does not exist in a browser;
 * the browser path uses `webTransports.ts` (Web Bluetooth / Web Serial) instead.
 */
import type { Transport } from '../core/elm327';

export interface FoundAdapter {
  id: string;
  name: string;
  rssi: number | null;
}

export async function requestBlePermissions(): Promise<boolean> {
  return true;
}

export async function scanForAdapters(): Promise<FoundAdapter[]> {
  throw new Error('Im Browser gibt es keine Suche; die Auswahl öffnet der Browser selbst.');
}

export function getBleManager(): never {
  throw new Error('Native Bluetooth ist im Browser nicht verfügbar.');
}

export class BleTransport implements Transport {
  constructor(..._args: unknown[]) {
    throw new Error('Native Bluetooth ist im Browser nicht verfügbar.');
  }
  setDataHandler(): void {}
  async open(): Promise<void> {}
  async close(): Promise<void> {}
  async write(): Promise<void> {}
}
