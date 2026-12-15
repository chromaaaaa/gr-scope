import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { parseLog, type ImportedLog } from '../core/import';
import { comparePulls, detectPulls, type Pull } from '../core/pulls';
import { Btn, Label, Panel, themed, useKit } from './kit';
import { pickTextFile } from './pickFile';
import { F, clock, fmt, type Palette } from './theme';

/** Import a recording (Car Scanner or this app's CSV), find the full-load pulls and compare two of them. */
export function Analyse() {
  const { c } = useKit();
  const st = styles(c);
  const [fileName, setFileName] = useState<string | null>(null);
  const [log, setLog] = useState<ImportedLog | null>(null);
  const [pulls, setPulls] = useState<Pull[]>([]);
  const [picked, setPicked] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);

  const pick = async () => {
    setError(null);
    try {
      const res = await pickTextFile();
      if (!res) return;
      const parsed = parseLog(res.text);
      setFileName(res.name);
      setLog(parsed);
      setPulls(detectPulls(parsed.samples));
      setPicked([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const toggle = (i: number) =>
    setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : p.length >= 2 ? [p[1], i] : [...p, i]));

  const rows = picked.length === 2 ? comparePulls(pulls[picked[0]], pulls[picked[1]]) : [];

  return (
    <View style={st.stack}>
      <Panel title="Aufzeichnung laden">
        <Text style={st.muted}>
          Lade eine Aufzeichnung aus Car Scanner oder dieser App. Die App findet die Volllast-Züge und vergleicht sie.
        </Text>
        <Btn variant="red" label="CSV-Datei laden" onPress={pick} />
        {error && <Text style={st.warn}>{error}</Text>}
        {log && (
          <View style={st.block}>
            <Text style={st.blockTitle}>{fileName}</Text>
            <Text style={st.muted}>
              {log.source === 'carscanner' ? 'Car Scanner' : 'GR Yaris Scope'} · {log.samples.length} Werte · {log.meta.size} Messgrößen
              {log.skippedRows ? ` · ${log.skippedRows} Zeilen übersprungen` : ''}
            </Text>
          </View>
        )}
        {log && pulls.length === 0 && (
          <Text style={st.muted}>
            Keine Volllast-Züge gefunden (Drehzahl ab 3.500 U/min, mindestens 2 s). Ohne Drehzahl in der Datei geht es nicht.
          </Text>
        )}
      </Panel>

      {pulls.length > 0 && (
        <Panel title="Züge">
          <Label>Tippe zwei an zum Vergleichen</Label>
          {pulls.map((p, i) => (
            <Pressable key={p.start} style={[st.block, picked.includes(i) && { borderColor: c.red }]} onPress={() => toggle(i)}>
              <Text style={st.blockTitle}>
                Zug {i + 1} · {clock(p.start)} · {fmt(p.durationS, 1)} s
              </Text>
              <Text style={st.muted}>
                max. {fmt(p.rpmMax)} U/min · Anstieg {fmt(p.rpmRisePerS)} U/min/s
                {p.maxMapDropKpa !== null ? ` · Druckeinbruch ${fmt(p.maxMapDropKpa)} kPa` : ''}
              </Text>
            </Pressable>
          ))}
        </Panel>
      )}

      {rows.length > 0 && (
        <Panel title="Vergleich">
          <View style={st.tr}>
            <Text style={[st.td, st.th, { flex: 2 }]}> </Text>
            <Text style={[st.td, st.th]}>Zug {picked[0] + 1}</Text>
            <Text style={[st.td, st.th]}>Zug {picked[1] + 1}</Text>
            <Text style={[st.td, st.th]}>Diff.</Text>
          </View>
          {rows.map((r) => (
            <View key={r.label} style={st.tr}>
              <Text style={[st.td, { flex: 2 }]}>{r.label}</Text>
              <Text style={st.td}>{fmt(r.a, 1)}</Text>
              <Text style={st.td}>{fmt(r.b, 1)}</Text>
              <Text style={[st.td, r.delta !== null && Math.abs(r.delta) > 0 && { color: c.amber }]}>
                {r.delta === null ? 'n/a' : (r.delta > 0 ? '+' : '') + fmt(r.delta, 1)}
              </Text>
            </View>
          ))}
        </Panel>
      )}
    </View>
  );
}

const styles = themed((c: Palette) =>
  StyleSheet.create({
    stack: { gap: 16 },
    muted: { color: c.muted, fontFamily: F.body, fontSize: 13.5, lineHeight: 19 },
    warn: { color: c.amber, fontFamily: F.body, fontSize: 13.5 },
    block: { backgroundColor: c.surface2, borderColor: c.line, borderWidth: 1, borderRadius: 2, padding: 12, gap: 2 },
    blockTitle: { color: c.fg, fontFamily: F.display, fontSize: 18, letterSpacing: 0.6 },
    tr: { flexDirection: 'row', paddingVertical: 6, borderTopColor: c.line, borderTopWidth: 1 },
    td: { flex: 1, color: c.fg, fontFamily: F.body, fontSize: 13, fontVariant: ['tabular-nums'] },
    th: { color: c.muted, fontFamily: F.bodyBold, letterSpacing: 1, textTransform: 'uppercase', fontSize: 11 },
  }),
);
