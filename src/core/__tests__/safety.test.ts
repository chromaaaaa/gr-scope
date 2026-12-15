import { describe, expect, it } from 'vitest';
import { checkCommand } from '../safety';

const ok = (c: string) => expect(checkCommand(c).ok, c).toBe(true);
const blocked = (c: string) => expect(checkCommand(c).ok, c).toBe(false);

describe('read-only gate', () => {
  it('allows standard read requests', () => {
    ['010C', '01 0D', '0100', '0902', '03', '07', '0A', '020C00', '2101', '22F40C', '1902AF', '190A'].forEach(ok);
  });

  it('allows harmless adapter configuration', () => {
    ['ATZ', 'ATE0', 'ATL0', 'ATS0', 'ATH0', 'ATCAF1', 'ATSP0', 'ATSP6', 'ATSH7E0', 'ATRV', 'ATI', 'atdpn'].forEach(ok);
  });

  it('blocks clearing fault codes', () => {
    blocked('04'); // clear emissions DTCs
    blocked('14FFFFFF'); // UDS clearDiagnosticInformation
  });

  it('blocks writing, coding, security access and routines', () => {
    blocked('2EF19001'); // writeDataByIdentifier
    blocked('2F0101'); // inputOutputControl (actuator tests)
    blocked('2701'); // securityAccess
    blocked('3101FF00'); // routineControl
    blocked('1003'); // diagnosticSessionControl
    blocked('1101'); // ecuReset
    blocked('2E');
    blocked('3401'); // requestDownload (flashing)
    blocked('3D'); // writeMemoryByAddress
    blocked('08'); // control of on-board system
    blocked('85');
  });

  it('blocks non-read sub-functions of service 19 and malformed input', () => {
    blocked('1903'); // sub-function not on the read list
    blocked('19');
    blocked('');
    blocked('XYZ');
    blocked('010'); // odd length
    blocked('0101020304050607'); // too long
    ok('010C0D'); // several PIDs per request are plain reads
    ok('010C0D0B0511042F'.slice(0, 14)); // six PIDs
    blocked('010C0D0B05110433'); // seven PIDs
    blocked('0902'.concat('01')); // service 09 stays one PID
  });

  it('blocks dangerous or unknown AT commands', () => {
    blocked('ATPP FF SV 00'); // writes adapter EEPROM
    blocked('ATBRD23'); // baud rate change
    blocked('ATIB10');
    blocked('ATSHXYZ');
    blocked('ATMA'); // monitor all
    blocked('ATTA');
  });

  it('cannot be bypassed with whitespace or case', () => {
    blocked('  2e f1 90 01 ');
    blocked('1 4 f f f f f f');
    ok(' 01 0c ');
  });
});
