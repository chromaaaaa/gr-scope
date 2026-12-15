import { requireNativeModule } from 'expo';

export interface PairedDevice {
  address: string;
  name: string;
}

export interface NativeSubscription {
  remove(): void;
}

/** What the native Kotlin module offers. Kept small so tests can stand in for it. */
export interface RfcommNative {
  isEnabled(): Promise<boolean>;
  pairedDevices(): Promise<PairedDevice[]>;
  connect(address: string): Promise<void>;
  write(data: string): Promise<void>;
  disconnect(): Promise<void>;
  addListener(event: 'onData', listener: (e: { data: string }) => void): NativeSubscription;
  addListener(event: 'onClosed', listener: (e: { reason: string }) => void): NativeSubscription;
}

let cached: RfcommNative | null = null;

/** Throws on iOS or in Expo Go, where the native module does not exist. */
export function getRfcomm(): RfcommNative {
  if (!cached) cached = requireNativeModule<RfcommNative>('RfcommSerial');
  return cached;
}
