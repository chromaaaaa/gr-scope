import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { formulaText, partText } from '../core/correlate';
import { SCAN_RANGES, rangeSize } from '../core/discover';
import { TILE_META, type useDrive } from '../state/useDrive';
import { Btn, Chip, Label, Panel, themed, useKit } from './kit';
import { F, type Palette } from './theme';

type Drive = ReturnType<typeof useDrive>;

const hexBytes = (b: number[]) => b.map((x) => x.toString(16).toUpperCase().padStart(2, '0')).join(' ');
const num = (x: number) => (Math.abs(x) >= 100 ? x.toFixed(1) : x.toPrecision(3)).replace('.', ',');

export function Entdecker({ drive, connected }: { drive: Drive; connected: boolean }) {
  const { c } = useKit();
  const st = styles(c);
  const [header, setHeader] = useState<string | null>(null);
  const [rangeId, setRangeId] = useState('quick');
  const busy = drive.scan.job !== null;
  const name = (id: string) => TILE_META.get(id)?.name ?? id;
  const dataCount = drive.foundDids.filter((f) => f.kind === 'data').length;
  const activeHeader = header ?? drive.ecus?.[0]?.header ?? '7E0';
  const range = SCAN_RANGES.find((r) => r.id === rangeId) ?? SCAN_RANGES[0];
  const minutes = Math.max(1, Math.round(rangeSize(range) / 15 / 60));

  if (!connected) {
    return (
      <Panel title="Entdecker">
        <Text style={st.muted}>Zum Entdecken zuerst verbinden (Tab Live).</Text>
      </Panel>
    );
  }

  return (
    <View style={st.stack}>
      <Panel title="Entdecker für Toyota-Werte">
        <Text style={st.muted}>
          Das Auto kann keine Liste seiner Toyota-Werte nennen. Der Entdecker fragt deshalb Kennungen der Reihe nach ab und merkt sich, welche
          antworten. Danach schreibt er sie mit, während du fährst, und vergleicht sie mit Drehzahl, Gas und anderen bekannten Werten. Es werden
          nur Leseanfragen gesendet. Am besten im Stand mit eingeschalteter Zündung suchen.
        </Text>
      </Panel>

      <Panel title="1 · Steuergeräte suchen">
        <Btn variant="red" disabled={busy} onPress={drive.findEcus} label={drive.scan.job === 'ecus' ? 'Suche läuft …' : 'Steuergeräte suchen'} />
        {drive.ecus !== null && drive.ecus.length > 0 && (
          <View style={st.chips}>
            {drive.ecus.map((e) => (
              <Chip key={e.header} label={`${e.header} · ${e.hint}`} on={activeHeader === e.header} onPress={() => setHeader(e.header)} disabled={busy} />
            ))}
          </View>
        )}
        {drive.ecus !== null && drive.scan.job !== 'ecus' && drive.ecus.length === 0 && (
          <Text style={st.muted}>Es hat kein Steuergerät geantwortet. Du kannst trotzdem unten die Adresse 7E0 (Motor) abfragen.</Text>
        )}
        {drive.scan.message && drive.scan.job === null && <Text style={st.warn}>{drive.scan.message}</Text>}
      </Panel>

      <Panel title="2 · Kennungen suchen">
        <Text style={st.muted}>Steuergerät {activeHeader}. Die Live-Werte pausieren, solange gesucht wird.</Text>
        <View style={st.chips}>
          {SCAN_RANGES.map((r) => (
            <Chip key={r.id} label={r.label} on={rangeId === r.id} onPress={() => setRangeId(r.id)} disabled={busy} />
          ))}
        </View>
        <Text style={st.muted}>{rangeSize(range)} Kennungen, grob {minutes} {minutes === 1 ? 'Minute' : 'Minuten'}.</Text>
        {drive.scan.job === 'dids' ? (
          <Btn label="Suche stoppen" onPress={drive.stopScan} />
        ) : (
          <Btn variant="red" disabled={busy} onPress={() => drive.startScan(activeHeader, rangeId)} label="Kennungen suchen" />
        )}
        {drive.scan.total > 0 && (
          <Text style={st.text}>
            {drive.scan.done} von {drive.scan.total} gefragt · {dataCount} mit Daten
          </Text>
        )}
        {drive.scan.message && drive.scan.job === null && drive.scan.total > 0 && <Text style={st.warn}>{drive.scan.message}</Text>}
        {drive.foundDids.length > 0 && (
          <View style={st.list}>
            <Label>Gefunden ({drive.foundDids.length})</Label>
            {drive.foundDids.slice(0, 60).map((f) => (
              <Text key={f.header + f.did} style={st.mono}>
                {f.header} {f.did} · {f.kind === 'data' ? hexBytes(f.bytes) : f.kind === 'busy' ? 'gerade nicht lesbar' : 'gesperrt (nicht abgefragt)'}
              </Text>
            ))}
            {drive.foundDids.length > 60 && <Text style={st.muted}>… und {drive.foundDids.length - 60} weitere (im Export vollständig).</Text>}
          </View>
        )}
      </Panel>

      <Panel title="3 · Mitschreiben und vergleichen">
        <Text style={st.muted}>
          Schreibt bis zu 24 gefundene Rohwerte zusammen mit Drehzahl, Gas, Saugrohrdruck und Tempo mit. Fahre dann mit viel Abwechslung: Gas geben
          und lupfen, Gänge wechseln, bremsen. Je abwechslungsreicher, desto besser die Zuordnung.
        </Text>
        <Btn variant="red" disabled={busy || dataCount === 0} onPress={drive.watchFound} label={drive.watching > 0 ? `Mitschreiben aktiv (${drive.watching}) · neu starten` : `Gefundene mitschreiben (${Math.min(dataCount, 24)})`} />
        <Btn disabled={busy || drive.watching === 0} onPress={drive.analyse} label="Mit bekannten Werten vergleichen" />
        {drive.correlation && (
          <View style={st.list}>
            <Label>Vorschläge</Label>
            {drive.correlation.suggestions.length === 0 && <Text style={st.muted}>Kein Rohwert passt eindeutig zu einem bekannten Wert. Länger und abwechslungsreicher fahren.</Text>}
            {drive.correlation.suggestions.map((s) => (
              <View key={s.sensorId} style={st.sug}>
                <Text style={st.text}>
                  {name(s.sensorId)}, {partText(s)}, folgt {name(s.refId)}
                </Text>
                <Text style={st.mono}>
                  r = {num(s.r)} · {s.n} Punkte · {name(s.refId)} ≈ {formulaText(s.a, s.b)}
                </Text>
              </View>
            ))}
            {drive.correlation.constant.length > 0 && <Text style={st.muted}>Konstant geblieben: {drive.correlation.constant.map(name).join(', ')}</Text>}
            {drive.correlation.unmatched.length > 0 && <Text style={st.muted}>Verändert, aber ohne Treffer: {drive.correlation.unmatched.map(name).join(', ')}</Text>}
            {drive.correlation.tooFew.length > 0 && <Text style={st.muted}>Zu wenige Messwerte: {drive.correlation.tooFew.map(name).join(', ')}</Text>}
            <Text style={st.muted}>Das sind Hinweise, keine Gewissheit. Werte, die gleichzeitig steigen, passen auch zufällig zusammen.</Text>
          </View>
        )}
        {drive.foundDids.length > 0 && <Btn label="Ergebnis teilen" onPress={drive.exportDiscovery} />}
        {drive.exportMessage && <Text style={st.warn}>{drive.exportMessage}</Text>}
      </Panel>
    </View>
  );
}

const styles = themed((c: Palette) =>
  StyleSheet.create({
    stack: { gap: 16 },
    muted: { color: c.muted, fontFamily: F.body, fontSize: 13.5, lineHeight: 19 },
    warn: { color: c.amber, fontFamily: F.body, fontSize: 13.5 },
    text: { color: c.fg, fontFamily: F.body, fontSize: 14.5 },
    mono: { color: c.muted, fontFamily: F.mono, fontSize: 12.5 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    list: { gap: 4, borderTopColor: c.line, borderTopWidth: 1, paddingTop: 10 },
    sug: { gap: 2, borderTopColor: c.line, borderTopWidth: 1, paddingTop: 6 },
  }),
);
