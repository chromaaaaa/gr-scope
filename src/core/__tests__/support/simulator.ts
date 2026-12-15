/**
 * Fake ELM327 + fake car, so the whole app can be developed and demoed
 * without a vehicle. Speaks the same text protocol as a real adapter
 * (echo/spaces switches, SEARCHING..., NO DATA, '>' prompt, chunked output).
 */
import type { Transport } from '../../elm327';

export interface SimulatorOptions {
  /** Time one request takes, ms. 60 ms ~ 16 requests/s like a typical BLE adapter. */
  latencyMs?: number;
  /** Deliver answers in two chunks to exercise the client's buffering. */
  chunked?: boolean;
  now?: () => number;
  /** Trouble codes the simulated car reports. Default: one pending lean code, nothing stored. */
  dtcs?: { stored?: string[]; pending?: string[]; permanent?: string[] | null };
  /** 17-character demo VIN; never a real one. */
  vin?: string;
}

interface Vehicle {
  rpm: number;
  speed: number;
  throttle: number; // 0..1
  map: number;
  load: number;
  coolant: number;
  oil: number;
  iat: number;
  baro: number;
  timing: number;
  maf: number;
  battery: number;
  stft: number;
  ltft: number;
  runtime: number;
  fuelLevel: number;
}

/** A looping "drive": pull away, accelerate with boost, lift off, coast. */
export function vehicleAt(tSec: number): Vehicle {
  const phase = (tSec % 40) / 40;
  const throttle =
    phase < 0.1 ? 0.1 : phase < 0.55 ? 0.35 + 0.65 * Math.sin(((phase - 0.1) / 0.45) * Math.PI) : 0.05;
  const rpm = 850 + throttle * 5600 * (0.6 + 0.4 * Math.min(1, tSec / 5));
  const speed = Math.min(190, 0.026 * rpm * (0.4 + throttle));
  const baro = 98.5;
  const boostKpa = throttle > 0.4 ? (throttle - 0.4) * 160 * Math.min(1, rpm / 4500) : throttle * 20 - 15;
  const map = baro + boostKpa;
  return {
    rpm,
    speed,
    throttle,
    map,
    load: Math.min(100, 20 + throttle * 90),
    coolant: 60 + 32 * (1 - Math.exp(-tSec / 240)),
    oil: 55 + 40 * (1 - Math.exp(-tSec / 400)),
    iat: 24 + 14 * throttle,
    baro,
    timing: 8 + throttle * 16 - Math.max(0, boostKpa) * 0.05,
    maf: (rpm / 1000) * (map / 100) * 2.6,
    battery: 14.1 - throttle * 0.2,
    stft: 2.5 * Math.sin(tSec / 3),
    ltft: 1.5,
    runtime: tSec,
    fuelLevel: 62,
  };
}

type Encoder = (v: Vehicle) => number[];
const u8 = (x: number) => [Math.max(0, Math.min(255, Math.round(x)))];
const u16 = (x: number) => {
  const n = Math.max(0, Math.min(65535, Math.round(x)));
  return [n >> 8, n & 0xff];
};

const ENCODERS: Record<number, Encoder> = {
  0x04: (v) => u8((v.load * 255) / 100),
  0x05: (v) => u8(v.coolant + 40),
  0x06: (v) => u8((v.stft + 100) * 1.28),
  0x07: (v) => u8((v.ltft + 100) * 1.28),
  0x0b: (v) => u8(v.map),
  0x0c: (v) => u16(v.rpm * 4),
  0x0d: (v) => u8(v.speed),
  0x0e: (v) => u8((v.timing + 64) * 2),
  0x0f: (v) => u8(v.iat + 40),
  0x10: (v) => u16(v.maf * 100),
  0x11: (v) => u8(v.throttle * 255),
  0x1f: (v) => u16(v.runtime),
  0x2f: (v) => u8((v.fuelLevel * 255) / 100),
  0x33: (v) => u8(v.baro),
  0x42: (v) => u16(v.battery * 1000),
  0x5c: (v) => u8(v.oil + 40),
};

const SUPPORTED = new Set(Object.keys(ENCODERS).map(Number));

function supportMask(base: number): number[] {
  let mask = 0;
  for (let i = 1; i <= 32; i++) {
    const pid = base + i;
    const has = i === 32 ? [...SUPPORTED].some((p) => p > base + 32) : SUPPORTED.has(pid);
    if (has) mask = (mask | (1 << (32 - i))) >>> 0;
  }
  return [(mask >>> 24) & 0xff, (mask >>> 16) & 0xff, (mask >>> 8) & 0xff, mask & 0xff];
}

function dtcBytes(code: string): number[] {
  const m = /^([PCBU])([0-3])([0-9A-F])([0-9A-F])([0-9A-F])$/i.exec(code);
  if (!m) return [0, 0];
  const letter = 'PCBU'.indexOf(m[1].toUpperCase());
  const n = (i: number) => parseInt(m[i], 16);
  return [(letter << 6) | (n(2) << 4) | n(3), (n(4) << 4) | n(5)];
}

export class SimulatedElm implements Transport {
  private handler: (chunk: string) => void = () => undefined;
  private input = '';
  private echo = true;
  private spaces = true;
  private searched = false;
  private t0 = 0;
  /** Everything the client sent, for tests. */
  public readonly received: string[] = [];

  private readonly dtcs: { stored: string[]; pending: string[]; permanent: string[] | null };
  private readonly vin: string;
  private readonly latencyMs: number;
  private readonly chunked: boolean;
  private readonly now: () => number;

  constructor(options: SimulatorOptions = {}) {
    this.dtcs = {
      stored: options.dtcs?.stored ?? [],
      pending: options.dtcs?.pending ?? ['P0171'],
      permanent: options.dtcs?.permanent === undefined ? null : options.dtcs.permanent,
    };
    this.vin = (options.vin ?? 'SIMULIERT00000001').padEnd(17, '0').slice(0, 17);
    this.latencyMs = options.latencyMs ?? 60;
    this.chunked = options.chunked ?? true;
    this.now = options.now ?? Date.now;
  }

  async open(): Promise<void> {
    this.t0 = this.now();
    this.input = '';
  }

  async close(): Promise<void> {
    this.handler = () => undefined;
  }

  setDataHandler(handler: (chunk: string) => void): void {
    this.handler = handler;
  }

  async write(data: string): Promise<void> {
    this.input += data;
    let idx: number;
    while ((idx = this.input.indexOf('\r')) >= 0) {
      const line = this.input.slice(0, idx);
      this.input = this.input.slice(idx + 1);
      this.received.push(line);
      this.respond(line);
    }
  }

  /** Set false to imitate a simple adapter that answers "?" to the reply-count digit. */
  public acceptsReplyCount = true;

  private respond(line: string): void {
    const cmd = line.replace(/\s+/g, '').toUpperCase();
    let body: string;

    if (cmd.startsWith('AT')) {
      body = this.at(cmd);
    } else {
      // A real ELM327 accepts one extra digit after an OBD request: the number of replies to wait for.
      body =
        cmd.length % 2 === 1
          ? this.acceptsReplyCount
            ? this.obd(cmd.slice(0, -1))
            : '?'
          : this.obd(cmd);
    }
    const text = (this.echo ? line + '\r' : '') + body + '\r\r>';
    this.deliver(text);
  }

  private at(cmd: string): string {
    if (cmd === 'ATZ') {
      this.echo = true;
      this.spaces = true;
      this.searched = false;
      return '\r\rELM327 v1.5';
    }
    if (cmd === 'ATE0') this.echo = false;
    else if (cmd === 'ATE1') this.echo = true;
    else if (cmd === 'ATS0') this.spaces = false;
    else if (cmd === 'ATS1') this.spaces = true;
    else if (cmd === 'ATI') return 'ELM327 v1.5';
    else if (cmd === 'ATRV') return '14.1V';
    else if (cmd === 'ATDPN') return 'A6';
    else if (/^AT(L|H|CAF|AT|ST|SP|TP|SH|CRA|FC|CP|SS|AL|WS|@1|DP)/.test(cmd)) return 'OK';
    else return '?';
    return 'OK';
  }

  private obd(cmd: string): string {
    const bytes: number[] = [];
    for (let i = 0; i + 1 < cmd.length; i += 2) bytes.push(parseInt(cmd.slice(i, i + 2), 16));
    const search = this.searched ? '' : 'SEARCHING...\r';
    this.searched = true;

    if (bytes.length === 1 && [0x03, 0x07, 0x0a].includes(bytes[0])) {
      const list = bytes[0] === 0x03 ? this.dtcs.stored : bytes[0] === 0x07 ? this.dtcs.pending : this.dtcs.permanent;
      if (list === null) return search + 'NO DATA';
      const data = list.flatMap(dtcBytes);
      return search + this.hex([bytes[0] + 0x40, list.length, ...data]);
    }
    if (bytes.length === 2 && bytes[0] === 0x09 && bytes[1] === 0x02) {
      // Multi-frame, as the adapter prints it with headers off: length line, then numbered lines.
      const msg = [0x49, 0x02, 0x01, ...[...this.vin].map((c) => c.charCodeAt(0))];
      const h = (a: number[]) => a.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(this.spaces ? ' ' : '');
      const lines = [msg.length.toString(16).toUpperCase().padStart(3, '0'), `0: ${h(msg.slice(0, 6))}`];
      for (let i = 6, n = 1; i < msg.length; i += 7, n++) lines.push(`${n}: ${h(msg.slice(i, i + 7))}`);
      return search + lines.join('\r');
    }
    if (bytes.length === 2 && bytes[0] === 0x01 && bytes[1] === 0x01) {
      // MIL off, 0 stored codes; misfire/fuel/components supported and complete; catalyst, EVAP, O2 supported, EVAP not complete.
      return search + this.hex([0x41, 0x01, 0x00, 0x07, 0xe5, 0x04]);
    }
    if (bytes.length === 2 && bytes[0] === 0x01) {
      const pid = bytes[1];
      if (pid % 0x20 === 0) return search + this.hex([0x41, pid, ...supportMask(pid)]);
      const enc = ENCODERS[pid];
      if (!enc) return search + 'NO DATA';
      const v = vehicleAt((this.now() - this.t0) / 1000);
      return search + this.hex([0x41, pid, ...enc(v)]);
    }
    return search + 'NO DATA';
  }

  private hex(bytes: number[]): string {
    const parts = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0'));
    return parts.join(this.spaces ? ' ' : '');
  }

  private deliver(text: string): void {
    const send = () => {
      if (this.chunked && text.length > 4) {
        const cut = Math.floor(text.length / 2);
        this.handler(text.slice(0, cut));
        setTimeout(() => this.handler(text.slice(cut)), 1);
      } else {
        this.handler(text);
      }
    };
    if (this.latencyMs <= 0) send();
    else setTimeout(send, this.latencyMs);
  }
}
