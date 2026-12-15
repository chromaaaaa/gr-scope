/**
 * Discovery of manufacturer data (read-only).
 *
 * There is no request that lists the manufacturer values of an ECU, so this asks for them one by one
 * (service 22, "read data by identifier") and notes which identifiers answer. Every request is a plain
 * read that the safety gate already accepts; an identifier the ECU does not know is refused harmlessly.
 * The result is a list of raw values WITHOUT names or formulas: `correlate.ts` helps to find out what they mean.
 */
import type { Sensor } from './catalog';
import { ElmClient, ElmError } from './elm327';

export interface EcuCandidate {
  header: string;
  /** What this address is commonly used for on Toyotas. Only a hint, never relied on. */
  hint: string;
}

export const ECU_CANDIDATES: EcuCandidate[] = [
  { header: '7E0', hint: 'Motor' },
  { header: '7E1', hint: 'Getriebe' },
  { header: '7E2', hint: 'weiteres Antriebs-Steuergerät' },
  { header: '7E3', hint: 'weiteres Antriebs-Steuergerät' },
  { header: '700', hint: 'Toyota-Zusatzadresse (Gaspedal-Wert laut Community)' },
  { header: '7B0', hint: 'Bremse / Stabilität' },
  { header: '7A0', hint: 'Karosserie' },
  { header: '7C0', hint: 'Kombiinstrument' },
  { header: '7C4', hint: 'weiteres Steuergerät' },
];

export interface FoundEcu extends EcuCandidate {
  /** The ECU answered with data or with a refusal; either way something is listening there. */
  answered: 'data' | 'refused';
}

export interface ScanRange {
  id: string;
  label: string;
  ranges: Array<[number, number]>;
}

export const SCAN_RANGES: ScanRange[] = [
  { id: 'quick', label: 'Schnell: 1000–10FF und 1F00–1FFF', ranges: [[0x1000, 0x10ff], [0x1f00, 0x1fff]] },
  { id: 'k1', label: 'Mittel: 1000–1FFF', ranges: [[0x1000, 0x1fff]] },
  { id: 'f1', label: 'Kennungen: F100–F1FF', ranges: [[0xf100, 0xf1ff]] },
  { id: 'all', label: 'Alles: 0000–FFFF (über eine Stunde)', ranges: [[0x0000, 0xffff]] },
];

export const rangeSize = (r: ScanRange): number => r.ranges.reduce((n, [a, b]) => n + (b - a + 1), 0);

export const hex4 = (n: number): string => n.toString(16).toUpperCase().padStart(4, '0');

/** Which of the common ECU addresses answer a read of a standard identification value? */
export async function detectEcus(
  elm: ElmClient,
  opts: { isStopped?: () => boolean; onEcu?: (e: FoundEcu) => void } = {},
): Promise<FoundEcu[]> {
  const out: FoundEcu[] = [];
  await elm.setAnswerTimeout('19'); // 100 ms is plenty for an ECU that is there
  try {
    for (const cand of ECU_CANDIDATES) {
      if (opts.isStopped?.()) break;
      for (const did of ['F190', 'F187', 'F191']) {
        const r = await elm.probeDid(cand.header, did);
        if (r.kind !== 'none') {
          const e: FoundEcu = { ...cand, answered: r.kind === 'data' ? 'data' : 'refused' };
          out.push(e);
          opts.onEcu?.(e);
          break;
        }
      }
    }
  } finally {
    await elm.setAnswerTimeout('32').catch(() => undefined);
  }
  return out;
}

export interface FoundDid {
  header: string;
  did: string;
  /** data: readable now. busy: exists but the ECU said "not now". locked: exists but needs authorisation (not attempted). */
  kind: 'data' | 'busy' | 'locked';
  bytes: number[];
}

export interface ScanResult {
  found: FoundDid[];
  scanned: number;
  total: number;
  stopped: boolean;
  /** Why the scan ended early, if it did. */
  reason?: string;
}

// ISO 14229 negative response codes that mean "this identifier does not exist / cannot be asked like this".
const NRC_BUSY = new Set([0x22, 0x78]);
const NRC_LOCKED = new Set([0x33, 0x34, 0x35]);

export async function scanDids(
  elm: ElmClient,
  o: {
    header: string;
    range: ScanRange;
    isStopped?: () => boolean;
    onProgress?: (done: number, total: number, found: FoundDid[]) => void;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<ScanResult> {
  const sleep = o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const total = rangeSize(o.range);
  const found: FoundDid[] = [];
  let done = 0;
  let silent = 0;
  let reason: string | undefined;
  await elm.setAnswerTimeout('19');
  try {
    outer: for (const [from, to] of o.range.ranges) {
      for (let n = from; n <= to; n++) {
        if (o.isStopped?.()) {
          reason = 'Abgebrochen';
          break outer;
        }
        const did = hex4(n);
        try {
          const r = await elm.probeDid(o.header, did);
          silent = 0;
          if (r.kind === 'data') found.push({ header: o.header, did, kind: 'data', bytes: r.bytes });
          else if (r.kind === 'refused' && NRC_BUSY.has(r.nrc)) {
            found.push({ header: o.header, did, kind: 'busy', bytes: [] });
            if (r.nrc === 0x78) await sleep(250); // let a late answer arrive before the next request
          } else if (r.kind === 'refused' && NRC_LOCKED.has(r.nrc)) found.push({ header: o.header, did, kind: 'locked', bytes: [] });
        } catch (e) {
          if (e instanceof ElmError && (e.code === 'timeout' || e.code === 'bus_error')) {
            silent += 1;
            if (silent >= 6) {
              reason = 'Der Adapter antwortet nicht mehr (Verbindung getrennt?)';
              break outer;
            }
          } else throw e;
        }
        done += 1;
        if (done % 8 === 0 || done === total) o.onProgress?.(done, total, found);
      }
    }
  } finally {
    await elm.setAnswerTimeout('32').catch(() => undefined);
  }
  o.onProgress?.(done, total, found);
  return { found, scanned: done, total, stopped: reason === 'Abgebrochen', reason: reason === 'Abgebrochen' ? undefined : reason };
}

/** A raw sensor for a data identifier that answered (up to four bytes, big-endian, unsigned). */
export function sensorForDid(f: FoundDid): Sensor | null {
  if (f.kind !== 'data' || f.bytes.length === 0) return null;
  const length = Math.min(f.bytes.length, 4);
  return {
    id: `dx_${f.header}_${f.did}`,
    name: `${f.header} ${f.did} (Rohwert)`,
    unit: '',
    category: 'engine',
    request: `22${f.did}`,
    header: f.header,
    decode: { offset: 0, length, scale: 1, add: 0 },
    min: 0,
    max: 2 ** (8 * length),
    defaultHz: 2,
    source: 'manufacturer',
    verified: false,
    note: 'Entdeckter Rohwert ohne bekannte Bedeutung.',
  };
}

/** Number of bytes a discovered raw sensor decodes (needed to take the value apart again). */
export const byteLengthOf = (s: Sensor): number => s.decode.length;

export function discoveryToMarkdown(ecus: FoundEcu[] | null, found: FoundDid[]): string {
  const out = ['# Entdeckte Toyota-Kennungen', '', 'Nur gelesen (Dienst 22). Rohwerte ohne bestätigte Bedeutung.', ''];
  if (ecus) {
    out.push('## Steuergeräte', ...ecus.map((e) => `- ${e.header} (${e.hint})`), '');
  }
  out.push('## Kennungen', '', '| Adresse | Kennung | Status | Rohbytes |', '|---|---|---|---|');
  for (const f of found) {
    const bytes = f.bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
    out.push(`| ${f.header} | ${f.did} | ${f.kind === 'data' ? 'liefert Daten' : f.kind === 'busy' ? 'gerade nicht lesbar' : 'gesperrt'} | ${bytes} |`);
  }
  return out.join('\n') + '\n';
}
