/**
 * Read-only safety gate.
 *
 * EVERY string that goes out to the adapter passes through `checkCommand`.
 * It is an allow-list: anything not explicitly listed is rejected. There is no
 * way for the UI, the scheduler or the (future) AI layer to send a write,
 * coding, clear-DTC, security-access, routine or flashing request.
 */

export type GateResult =
  | { ok: true; kind: 'at' | 'obd'; command: string }
  | { ok: false; reason: string };

/** ELM327 configuration commands that only change adapter-local behaviour. */
const AT_ALLOWED: RegExp[] = [
  /^ATZ$/, // reset adapter
  /^ATWS$/, // warm start
  /^ATE[01]$/, // echo
  /^ATL[01]$/, // linefeeds
  /^ATS[01]$/, // spaces
  /^ATH[01]$/, // headers
  /^ATCAF[01]$/, // CAN auto formatting
  /^ATAT[012]$/, // adaptive timing
  /^ATST[0-9A-F]{2}$/, // response timeout
  /^ATSP[0-9A-C]$/, // select protocol
  /^ATTP[0-9A-C]$/, // try protocol
  /^ATDPN?$/, // describe protocol
  /^ATRV$/, // read battery voltage at adapter
  /^ATI$/, // adapter id
  /^AT@1$/, // device description
  /^ATSH(?:[0-9A-F]{3}|[0-9A-F]{6}|[0-9A-F]{8})$/, // set request header (target ECU)
  /^ATCRA(?:[0-9A-F]{3}|[0-9A-F]{8})?$/, // receive address filter
  /^ATFCSH(?:[0-9A-F]{3}|[0-9A-F]{8})$/, // flow-control header
  /^ATFCSD[0-9A-F]{2,12}$/, // flow-control data
  /^ATFCSM[0-2]$/, // flow-control mode
  /^ATCP[0-9A-F]{2}$/, // CAN priority bits
  /^ATSS$/, // standard (not auto) init
  /^ATAL$/, // allow long messages
];

/** UDS 0x19 sub-functions that only READ DTC information. */
const UDS_19_READ_SUBFUNCTIONS = new Set(['01', '02', '0A']);

const HEX = /^[0-9A-F]+$/;

/** Normalise user/adapter command text: strip whitespace, upper-case. */
export function normalize(raw: string): string {
  return raw.replace(/[\s\r\n]+/g, '').toUpperCase();
}

export function checkCommand(raw: string): GateResult {
  const cmd = normalize(raw);
  if (cmd.length === 0) return { ok: false, reason: 'empty command' };

  if (cmd.startsWith('AT')) {
    if (AT_ALLOWED.some((re) => re.test(cmd))) return { ok: true, kind: 'at', command: cmd };
    return { ok: false, reason: `AT command not on allow-list: ${cmd}` };
  }

  if (!HEX.test(cmd) || cmd.length % 2 !== 0) {
    return { ok: false, reason: 'not an AT command and not valid hex' };
  }
  if (cmd.length > 14) return { ok: false, reason: 'request longer than a single CAN frame' };

  const service = cmd.slice(0, 2);
  const rest = cmd.slice(2);

  switch (service) {
    // SAE J1979 -----------------------------------------------------------
    case '01': // current data: one to six PIDs per request (SAE J1979 allows up to six)
      return rest.length >= 2 && rest.length <= 12 ? ok(cmd) : no('service 01 takes one to six PIDs');
    case '09': // vehicle information
      return rest.length === 2 ? ok(cmd) : no('service 09 takes exactly one PID');
    case '02': // freeze frame: PID + frame number
      return rest.length === 4 ? ok(cmd) : no('service 02 takes PID + frame number');
    case '03': // stored DTCs
    case '07': // pending DTCs
    case '0A': // permanent DTCs
      return rest.length === 0 ? ok(cmd) : no(`service ${service} takes no parameters`);

    // Manufacturer / UDS read-only services ------------------------------
    case '21': // KWP2000 readDataByLocalIdentifier (Toyota "mode 21")
      return rest.length === 2 ? ok(cmd) : no('service 21 takes one local identifier');
    case '22': // UDS readDataByIdentifier
      return rest.length >= 4 && rest.length <= 12
        ? ok(cmd)
        : no('service 22 takes 1..5 two-byte identifiers');
    case '19': // UDS readDTCInformation (read sub-functions only)
      if (rest.length >= 2 && UDS_19_READ_SUBFUNCTIONS.has(rest.slice(0, 2))) return ok(cmd);
      return no('service 19 sub-function not on allow-list');

    default:
      return no(`service ${service} is blocked (read-only app)`);
  }
}

function ok(command: string): GateResult {
  return { ok: true, kind: 'obd', command };
}
function no(reason: string): GateResult {
  return { ok: false, reason };
}

export class BlockedCommandError extends Error {
  constructor(public readonly command: string, public readonly reason: string) {
    super(`Blocked command "${command}": ${reason}`);
    this.name = 'BlockedCommandError';
  }
}
