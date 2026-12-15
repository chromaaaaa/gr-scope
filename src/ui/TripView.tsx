import { StyleSheet, Text, TextInput, View } from 'react-native';

import type { TripEvaluation } from '../core/trip';
import type { useDrive } from '../state/useDrive';
import { Btn, Label, Panel, Tag, themed, useKit } from './kit';
import { F, clock, fmt, type Palette } from './theme';

type Drive = ReturnType<typeof useDrive>;

const dur = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`);

/** The evaluation of the drive that just ended. */
export function TripView({ drive, trip }: { drive: Drive; trip: TripEvaluation }) {
  const { c } = useKit();
  const st = styles(c);
  const warn = trip.findings.some((f) => f.level === 'warn');
  const connected = drive.status.state === 'running';

  return (
    <View style={st.stack}>
      <Panel title="Fahrt ausgewertet">
        <Text style={st.headline}>{trip.headline}</Text>
        <View style={st.tags}>
          <Tag>{dur(trip.durationS)}</Tag>
          <Tag>{trip.sampleCount} Werte</Tag>
          <Tag>{trip.sourceLabel}</Tag>
          {trip.endedBy === 'lost' && <Tag tone="amber">Verbindung abgebrochen</Tag>}
        </View>
        <View style={st.stats}>
          <Fact st={st} label="Max. Drehzahl" value={trip.peaks.rpm !== undefined ? `${fmt(trip.peaks.rpm)} U/min` : '–'} />
          <Fact st={st} label="Max. Ladedruck" value={trip.peaks.boost !== undefined ? `${fmt(trip.peaks.boost, 2)} bar` : '–'} />
          <Fact st={st} label="Max. Tempo" value={trip.peaks.speed !== undefined ? `${fmt(trip.peaks.speed)} km/h` : '–'} />
          <Fact
            st={st}
            label="Kühlmittel Start → Max"
            value={
              trip.conditions.coolantC !== undefined && trip.peaks.coolant !== undefined
                ? `${fmt(trip.conditions.coolantC)} → ${fmt(trip.peaks.coolant)} °C`
                : '–'
            }
          />
        </View>
        {connected && <Text style={st.muted}>Die Verbindung zum Fahrzeug besteht weiter, es wird nur nichts mehr aufgezeichnet.</Text>}
        {drive.exportMessage && <Text style={st.warn}>{drive.exportMessage}</Text>}
        <View style={st.chips}>
          <Btn variant="red" label="Auswertung teilen" onPress={drive.exportTripReport} />
          <Btn label="Rohdaten als CSV teilen" onPress={drive.exportCsv} />
          {connected ? (
            <>
              <Btn label="Neue Aufzeichnung" onPress={drive.startRecording} />
              <Btn variant="ghost" label="Zurück zu Live" onPress={drive.dismissTrip} />
              <Btn variant="ghost" label="Trennen" onPress={drive.disconnect} />
            </>
          ) : (
            <Btn variant="ghost" label="Neue Fahrt" onPress={drive.dismissTrip} />
          )}
        </View>
      </Panel>

      <Panel title="Auffälligkeiten">
        {trip.findings.length === 0 && <Text style={st.muted}>Nichts Auffälliges in den aufgezeichneten Werten (nach den Startschwellen der App).</Text>}
        {trip.findings.map((f, i) => (
          <Text key={i} style={[st.text, f.level === 'warn' && { color: c.amber }]}>
            {f.level === 'warn' ? '▲ ' : '· '}
            {f.text}
          </Text>
        ))}
        {warn && <Text style={st.muted}>Das sind Beobachtungen, keine Diagnose. Die Schwellen sind Startwerte der App.</Text>}
      </Panel>

      <Panel title={`Ereignisse (${trip.events.length})`}>
        {trip.events.length === 0 && <Text style={st.muted}>Kein Leistungseinbruch erkannt und nichts markiert.</Text>}
        {trip.events.map((e) => (
          <View key={e.event.id} style={st.event}>
            <Text style={st.eventTitle}>
              {clock(e.event.triggerT)} · {e.event.label}
            </Text>
            <Text style={st.muted}>{e.event.detail}</Text>
            <Text style={st.muted}>
              {[
                e.at.rpm !== undefined ? `${fmt(e.at.rpm)} U/min` : null,
                e.at.throttle !== undefined ? `Gas ${fmt(e.at.throttle)} %` : null,
                e.at.boost !== undefined ? `${fmt(e.at.boost, 2)} bar` : null,
                e.at.coolant !== undefined ? `Kühlmittel ${fmt(e.at.coolant)} °C` : null,
                e.pullIndex !== null ? `in Zug ${e.pullIndex + 1}` : null,
              ]
                .filter(Boolean)
                .join(' · ') || 'Keine Begleitwerte aufgezeichnet.'}
            </Text>
            <Btn label="Ereignis als CSV teilen" onPress={() => drive.exportEvent(e.event)} style={{ alignSelf: 'flex-start', marginTop: 8 }} />
          </View>
        ))}
        {trip.eventPattern.map((x, i) => (
          <Text key={i} style={st.text}>
            · {x}
          </Text>
        ))}
      </Panel>

      <Panel title={`Volllast-Züge (${trip.pulls.length})`}>
        {trip.pulls.length === 0 && (
          <Text style={st.muted}>Keine Volllast-Züge gefunden (Drehzahl ab 3.500 U/min, mindestens 2 s, Gas weit offen).</Text>
        )}
        {trip.pulls.map((p, i) => (
          <View key={p.start} style={st.block}>
            <Text style={st.eventTitle}>
              Zug {i + 1} · {clock(p.start)} · {fmt(p.durationS, 1)} s
            </Text>
            <Text style={st.muted}>
              max. {fmt(p.rpmMax)} U/min · Anstieg {fmt(p.rpmRisePerS)} U/min/s
              {p.maxMapDropKpa !== null ? ` · Druckeinbruch ${fmt(p.maxMapDropKpa)} kPa` : ''}
            </Text>
          </View>
        ))}
      </Panel>

      <Panel title="Werte der Fahrt">
        <View style={st.tr}>
          <Text style={[st.td, st.th, { flex: 2.4 }]}>Wert</Text>
          <Text style={[st.td, st.th]}>Min</Text>
          <Text style={[st.td, st.th]}>Mittel</Text>
          <Text style={[st.td, st.th]}>Max</Text>
        </View>
        {trip.stats.map((s) => {
          const d = s.max - s.min < 10 ? 2 : s.max - s.min < 100 ? 1 : 0;
          return (
            <View key={s.id} style={st.tr}>
              <Text style={[st.td, { flex: 2.4 }]}>
                {s.name} <Text style={{ color: c.muted }}>{s.unit}</Text>
              </Text>
              <Text style={st.td}>{fmt(s.min, d)}</Text>
              <Text style={st.td}>{fmt(s.mean, d)}</Text>
              <Text style={[st.td, s.outOfRange > 0 && { color: c.amber }]}>{fmt(s.max, d)}</Text>
            </View>
          );
        })}
      </Panel>

      <Panel title="Bericht für die Werkstatt">
        <Label>Beschreibung, wird in die Auswertung übernommen</Label>
        <TextInput
          style={st.input}
          value={drive.notes}
          onChangeText={drive.setNotes}
          placeholder="z. B. Schnitt bei 4.900 U/min, nur kalt, Gas voll offen"
          placeholderTextColor={c.muted}
          multiline
        />
        <Btn label="Auswertung teilen" onPress={drive.exportTripReport} />
      </Panel>
    </View>
  );
}

type St = ReturnType<typeof styles>;

function Fact({ st, label, value }: { st: St; label: string; value: string }) {
  return (
    <View style={st.fact}>
      <Label>{label}</Label>
      <Text style={st.factValue}>{value}</Text>
    </View>
  );
}

const styles = themed((c: Palette) =>
  StyleSheet.create({
    stack: { gap: 16 },
    headline: { color: c.fg, fontFamily: F.display, fontSize: 26, letterSpacing: 0.4 },
    tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 20, marginTop: 4 },
    fact: { gap: 2, minWidth: 130 },
    factValue: { color: c.fg, fontFamily: F.display, fontSize: 26, fontVariant: ['tabular-nums'] },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 4 },
    muted: { color: c.muted, fontFamily: F.body, fontSize: 13.5, lineHeight: 19 },
    warn: { color: c.amber, fontFamily: F.body, fontSize: 13.5 },
    text: { color: c.fg, fontFamily: F.body, fontSize: 14.5, lineHeight: 20 },
    event: { borderColor: c.red, borderWidth: 1, borderRadius: 2, padding: 14, backgroundColor: c.surface2, gap: 2 },
    eventTitle: { color: c.fg, fontFamily: F.display, fontSize: 18, letterSpacing: 0.6 },
    block: { backgroundColor: c.surface2, borderColor: c.line, borderWidth: 1, borderRadius: 2, padding: 12, gap: 2 },
    tr: { flexDirection: 'row', paddingVertical: 6, borderTopColor: c.line, borderTopWidth: 1 },
    td: { flex: 1, color: c.fg, fontFamily: F.body, fontSize: 13, fontVariant: ['tabular-nums'] },
    th: { color: c.muted, fontFamily: F.bodyBold, letterSpacing: 1, textTransform: 'uppercase', fontSize: 11 },
    input: { backgroundColor: c.surface2, borderColor: c.line, borderWidth: 1, borderRadius: 2, padding: 12, color: c.fg, fontFamily: F.body, minHeight: 72 },
  }),
);
