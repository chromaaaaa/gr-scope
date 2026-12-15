/**
 * ELM327-style adapter client.
 *
 * The transport (Bluetooth, USB, ...) is private to this class, so every byte
 * that leaves the app goes through the read-only gate in `safety.ts`.
 */
import { BlockedCommandError, checkCommand, normalize } from './safety';
import { PID_BYTES } from './catalog';

export interface Transport {
  open(): Promise<void>;
  close(): Promise<void>;
  write(data: string): Promise<void>;
  /** Register the single receiver for incoming text chunks. */
  setDataHandler(handler: (chunk: string) => void): void;
}

export type ElmErrorCode =
  | 'timeout'
  | 'no_data'
  | 'unable_to_connect'
  | 'bus_error'
  | 'unknown_command'
  | 'negative_response'
  | 'unexpected_response'
  | 'adapter_error';

export class ElmError extends Error {
  constructor(
    public readonly code: ElmErrorCode,
    message: string,
    public readonly nrc?: number,
  ) {
    super(message);
    this.name = 'ElmError';
  }
}

const ERROR_LINES: Array<[RegExp, ElmErrorCode]> = [
  [/^NODATA$/, 'no_data'],
  [/^UNABLETOCONNECT$/, 'unable_to_connect'],
  [/^BUSINIT:.*ERROR/, 'bus_error'],
  [/^(CANERROR|BUSERROR|BUSBUSY|FBERROR|DATAERROR|<DATAERROR|BUFFERFULL|LVRESET|ACTALERT)$/, 'bus_error'],
  [/^STOPPED$/, 'adapter_error'],
  [/^\?$/, 'unknown_command'],
];

/** Split raw adapter text into clean lines (prompt, empty and noise removed). */
export function cleanLines(raw: string, sentCommand?: string): string[] {
  const echo = sentCommand ? normalize(sentCommand) : null;
  return raw
    .replace(/>/g, '')
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .filter((l) => !/^SEARCHING/i.test(l))
    .filter((l) => !(echo && normalize(l) === echo));
}

/** Throw if the adapter reported an error instead of data. */
export function assertNoAdapterError(lines: string[]): void {
  for (const line of lines) {
    const key = line.replace(/\s+/g, '').toUpperCase();
    for (const [re, code] of ERROR_LINES) {
      if (re.test(key)) throw new ElmError(code, `Adapter reported: ${line}`);
    }
  }
}

/**
 * Turn adapter lines (headers off) into byte arrays, one per ECU response.
 * Handles ISO-TP multi-frame output ("014" length line + "0:" / "1:" lines).
 */
export function parseHexFrames(lines: string[]): number[][] {
  const frames: number[][] = [];
  let mf: { len: number; hex: string } | null = null;

  const toBytes = (hex: string): number[] => {
    const out: number[] = [];
    for (let i = 0; i + 1 < hex.length; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
    return out;
  };
  const flush = () => {
    if (mf) {
      frames.push(toBytes(mf.hex).slice(0, mf.len));
      mf = null;
    }
  };

  for (const line of lines) {
    const l = line.replace(/\s+/g, '').toUpperCase();
    const prefixed = /^[0-9A-F]:([0-9A-F]*)$/.exec(l);
    if (prefixed) {
      if (mf) mf.hex += prefixed[1];
      continue;
    }
    if (!/^[0-9A-F]+$/.test(l)) continue; // not hex: ignore noise
    if (l.length % 2 === 1) {
      flush();
      mf = { len: parseInt(l, 16), hex: '' };
      continue;
    }
    flush();
    frames.push(toBytes(l));
  }
  flush();
  return frames;
}

/** Number of identifier bytes echoed after the positive-response service byte. */
function idLength(service: number): number {
  switch (service) {
    case 0x03:
    case 0x07:
    case 0x0a:
      return 0;
    case 0x22:
      return 2;
    default:
      return 1;
  }
}

/** Payloads of every positive response (several ECUs may answer a functional request). */
export function extractAllPayloads(request: string, frames: number[][]): number[][] {
  const req = normalize(request);
  const service = parseInt(req.slice(0, 2), 16);
  const skip = 1 + idLength(service);
  const out = frames.filter((f) => f[0] === service + 0x40).map((f) => f.slice(skip));
  if (out.length) return out;
  return [extractPayload(request, frames)]; // throws the matching ElmError
}

/** Extract the data payload of a positive response to `request`. */
export function extractPayload(request: string, frames: number[][]): number[] {
  const req = normalize(request);
  const service = parseInt(req.slice(0, 2), 16);
  const positive = service + 0x40;
  const skip = 1 + idLength(service);

  for (const f of frames) {
    if (f[0] === positive) return f.slice(skip);
  }
  for (const f of frames) {
    if (f[0] === 0x7f && f[1] === service) {
      const nrc = f[2];
      // 0x78 = "response pending" is not an error for the caller to handle here.
      throw new ElmError(
        'negative_response',
        `ECU rejected ${req} (NRC 0x${(nrc ?? 0).toString(16).toUpperCase()})`,
        nrc,
      );
    }
  }
  throw new ElmError('unexpected_response', `No matching response to ${req}`);
}

export type DidProbe =
  | { kind: 'data'; bytes: number[] }
  | { kind: 'refused'; nrc: number }
  | { kind: 'none' };

export interface ElmOptions {
  /** OBD protocol for ATSP. "0" = automatic. The GR Yaris uses CAN 11/500 ("6"). */
  protocol?: string;
  defaultTimeoutMs?: number;
}

export class ElmClient {
  private buffer = '';
  private waiter: (() => void) | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private currentHeader: string | null = null;
  private opened = false;
  private fastReply = true;

  /** Round-trip time of the most recent successful query, in ms. */
  public lastLatencyMs = 0;
  public adapterInfo = '';

  constructor(private readonly transport: Transport, private readonly options: ElmOptions = {}) {
    this.transport.setDataHandler((chunk) => {
      this.buffer += chunk;
      if (this.buffer.includes('>') && this.waiter) this.waiter();
    });
  }

  async connect(): Promise<void> {
    await this.transport.open();
    this.opened = true;
    this.currentHeader = null;
    const reset = await this.send('ATZ', 4000);
    this.adapterInfo = reset.join(' ');
    for (const cmd of ['ATE0', 'ATL0', 'ATS0', 'ATH0', 'ATCAF1', `ATSP${this.options.protocol ?? '0'}`]) {
      await this.send(cmd);
    }
  }

  async close(): Promise<void> {
    if (!this.opened) return;
    this.opened = false;
    await this.transport.close();
  }

  /** Send one gated command and return the cleaned response lines. */
  send(command: string, timeoutMs?: number, expectReplies?: 1): Promise<string[]> {
    const gate = checkCommand(command);
    if (!gate.ok) return Promise.reject(new BlockedCommandError(command, gate.reason));
    // Adapter-side hint ("one reply expected"): the adapter answers as soon as that reply arrived
    // instead of waiting out its timeout for further ECUs. The gate has already approved the request itself.
    const wire = expectReplies && gate.kind === 'obd' ? gate.command + String(expectReplies) : gate.command;
    const run = () => this.sendNow(wire, timeoutMs ?? this.options.defaultTimeoutMs ?? 2500);
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /**
   * Query an OBD request and return the payload bytes of the positive response.
   * `header` selects the target ECU (e.g. "7E0"); omit for the functional address.
   */
  async query(request: string, header?: string, timeoutMs?: number): Promise<number[]> {
    const started = Date.now();
    const lines = await this.rawQuery(request, header, timeoutMs);
    assertNoAdapterError(lines);
    const payload = extractPayload(request, parseHexFrames(lines));
    this.lastLatencyMs = Date.now() - started;
    return payload;
  }

  /**
   * Ask for up to six mode-01 PIDs in one request. Returns the data bytes of every PID the answer
   * contained, in order, keyed by PID ("0C"). The answer is cut using `PID_BYTES` and checked on the way:
   * a part that does not start with a requested PID ends the walk, so a wrong length can only lose values,
   * never mix them up. May return fewer entries than asked (an ECU without multi-PID support answers only
   * the first PID or nothing).
   */
  async queryMulti(pids: string[], timeoutMs?: number): Promise<Map<string, number[]>> {
    const want = pids.map((p) => p.toUpperCase());
    const request = '01' + want.join('');
    const started = Date.now();
    const lines = await this.rawQuery(request, undefined, timeoutMs);
    assertNoAdapterError(lines);
    const frame = parseHexFrames(lines).find((f) => f[0] === 0x41);
    if (!frame) throw new ElmError('unexpected_response', `No matching response to ${request}`);
    const out = new Map<string, number[]>();
    const asked = new Set(want);
    let i = 1;
    while (i < frame.length) {
      const pid = frame[i].toString(16).toUpperCase().padStart(2, '0');
      const len = PID_BYTES[pid];
      if (!asked.has(pid) || out.has(pid) || len === undefined || i + 1 + len > frame.length) break;
      out.set(pid, frame.slice(i + 1, i + 1 + len));
      i += 1 + len;
    }
    this.lastLatencyMs = Date.now() - started;
    return out;
  }

  /**
   * Read one manufacturer data identifier (service 22) from one ECU and say what came back:
   * data, a refusal (negative response, with its code) or silence. Never throws for "no data".
   */
  async probeDid(header: string, did: string, timeoutMs?: number): Promise<DidProbe> {
    const id = did.toUpperCase();
    let lines: string[];
    try {
      lines = await this.rawQuery(`22${id}`, header, timeoutMs);
      assertNoAdapterError(lines);
    } catch (e) {
      if (e instanceof ElmError && e.code === 'no_data') return { kind: 'none' };
      throw e;
    }
    const hi = parseInt(id.slice(0, 2), 16);
    const lo = parseInt(id.slice(2), 16);
    const frames = parseHexFrames(lines);
    for (const f of frames) if (f[0] === 0x62 && f[1] === hi && f[2] === lo) return { kind: 'data', bytes: f.slice(3) };
    for (const f of frames) if (f[0] === 0x7f && f[1] === 0x22) return { kind: 'refused', nrc: f[2] ?? 0 };
    return { kind: 'none' };
  }

  /** How long the adapter waits for an answer, in 4 ms steps ("32" = 200 ms, the default). */
  async setAnswerTimeout(hex: string): Promise<void> {
    await this.send(`ATST${hex.toUpperCase()}`);
  }

  /** Select the target ECU, send one gated request and return the adapter's cleaned lines. */
  private async rawQuery(request: string, header: string | undefined, timeoutMs: number | undefined): Promise<string[]> {
    const wanted = header ?? '7DF';
    if (wanted !== this.currentHeader) {
      await this.send(`ATSH${wanted}`);
      this.currentHeader = wanted;
    }
    // Live data (service 01) and requests to one named ECU have exactly one answering ECU:
    // ask the adapter to return after the first reply.
    const service = normalize(request).slice(0, 2);
    const fast = this.fastReply && (service === '01' || (service === '22' && header !== undefined));
    let lines = await this.send(request, timeoutMs, fast ? 1 : undefined);
    if (fast && lines.some((l) => l.trim() === '?')) {
      this.fastReply = false; // adapter does not know the hint: go back to plain requests for good
      lines = await this.send(request, timeoutMs);
    }
    return lines;
  }

  /** Like `query`, but returns the payload of every ECU that answered. */
  async queryAll(request: string, header?: string, timeoutMs?: number): Promise<number[][]> {
    const wanted = header ?? '7DF';
    if (wanted !== this.currentHeader) {
      await this.send(`ATSH${wanted}`);
      this.currentHeader = wanted;
    }
    const lines = await this.send(request, timeoutMs);
    assertNoAdapterError(lines);
    return extractAllPayloads(request, parseHexFrames(lines));
  }

  private async sendNow(command: string, timeoutMs: number): Promise<string[]> {
    this.buffer = ''; // drop stale bytes from earlier timed-out commands
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new ElmError('timeout', `No answer to ${command} within ${timeoutMs} ms`));
      }, timeoutMs);
      this.waiter = () => {
        clearTimeout(timer);
        this.waiter = null;
        resolve();
      };
    });
    await this.transport.write(command + '\r');
    await done;

    const end = this.buffer.indexOf('>');
    const raw = this.buffer.slice(0, end);
    this.buffer = this.buffer.slice(end + 1);

    const lines = cleanLines(raw, command);
    // AT commands may legitimately answer "?" only when unsupported; surface it.
    if (command.startsWith('AT') && lines.some((l) => l.trim() === '?')) {
      throw new ElmError('unknown_command', `Adapter does not understand ${command}`);
    }
    return lines;
  }
}
