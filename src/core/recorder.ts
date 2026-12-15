import type { Sample } from './session';

export interface SensorMeta {
  id: string;
  name: string;
  unit: string;
}

export function csvField(value: string | number): string {
  const s = String(value);
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const round = (v: number) => Number(v.toFixed(3));

/** Collects samples of one drive and turns them into CSV. */
export class Recorder {
  private samples: Sample[] = [];

  get count(): number {
    return this.samples.length;
  }

  get all(): readonly Sample[] {
    return this.samples;
  }

  add(sample: Sample): void {
    this.samples.push(sample);
  }

  clear(): void {
    this.samples = [];
  }

  /**
   * One row per sample: time_ms,sensor_id,name,value,unit,out_of_range.
   * Exact (sensors are polled at different times) and easy to load anywhere.
   */
  toLongCsv(meta: ReadonlyMap<string, SensorMeta>): string {
    const rows = ['time_ms,sensor_id,name,value,unit,out_of_range'];
    const t0 = this.samples.length ? this.samples[0].t : 0;
    for (const s of this.samples) {
      const m = meta.get(s.sensorId);
      rows.push(
        [
          s.t - t0,
          csvField(s.sensorId),
          csvField(m?.name ?? s.sensorId),
          round(s.value),
          csvField(m?.unit ?? ''),
          s.outOfRange ? 1 : 0,
        ].join(','),
      );
    }
    return rows.join('\n') + '\n';
  }

  /**
   * One row per time bucket, one column per sensor, last value carried
   * forward. Handy for spreadsheets and plotting; resolution = bucketMs.
   */
  toWideCsv(meta: ReadonlyMap<string, SensorMeta>, bucketMs = 200): string {
    if (this.samples.length === 0) return 'time_s\n';
    const t0 = this.samples[0].t;
    const ids: string[] = [];
    for (const s of this.samples) if (!ids.includes(s.sensorId)) ids.push(s.sensorId);

    const buckets = new Map<number, Map<string, number>>();
    for (const s of this.samples) {
      const b = Math.floor((s.t - t0) / bucketMs);
      let row = buckets.get(b);
      if (!row) buckets.set(b, (row = new Map()));
      row.set(s.sensorId, s.value);
    }
    const keys = [...buckets.keys()].sort((x, y) => x - y);
    const last = new Map<string, number>();

    const header = [
      'time_s',
      ...ids.map((id) => {
        const m = meta.get(id);
        return csvField(m ? `${m.name} (${m.unit})` : id);
      }),
    ];
    const rows = [header.join(',')];
    for (const b of keys) {
      for (const [id, v] of buckets.get(b)!) last.set(id, v);
      rows.push(
        [
          round((b * bucketMs) / 1000),
          ...ids.map((id) => (last.has(id) ? round(last.get(id)!) : '')),
        ].join(','),
      );
    }
    return rows.join('\n') + '\n';
  }
}
