import { StyleSheet, Text, View } from 'react-native';

import { assessLive, type Dtc, type Finding } from '../core/diagnose';
import type { LiveValue } from '../state/useDrive';
import type { useDrive } from '../state/useDrive';
import { Btn, Label, Panel, themed, useKit } from './kit';
import { F, type Palette } from './theme';

type Drive = ReturnType<typeof useDrive>;

export function Diagnose({ drive, connected }: { drive: Drive; connected: boolean }) {
  const { c } = useKit();
  const st = styles(c);
  const live: Record<string, number | undefined> = {};
  for (const [id, v] of Object.entries(drive.values) as Array<[string, LiveValue]>) live[id] = v.value;
  const findings = assessLive(live);
  const r = drive.diag;
  const hasTrims = drive.values.ltft !== undefined || drive.values.stft !== undefined;

  if (!connected) {
    return (
      <Panel title="Diagnose">
        <Text style={st.muted}>Zum Auslesen zuerst verbinden (Tab Live).</Text>
      </Panel>
    );
  }

  return (
    <View style={st.stack}>
      <Panel title="Fehlerspeicher">
        <Text style={st.muted}>Liest Fehlerspeicher, Bereitschafts-Tests und Fahrzeugdaten. Es wird nichts gelöscht oder verändert.</Text>
        <Btn variant="red" disabled={drive.diagBusy} onPress={drive.runDiagnostics} label={drive.diagBusy ? 'Liest …' : r ? 'Erneut auslesen' : 'Fehlerspeicher auslesen'} />
        {drive.diagError && <Text style={st.warn}>{drive.diagError}</Text>}
      </Panel>

      {r && (
        <View style={st.stack}>
          <Block title="Motorkontrollleuchte" st={st}>
            <Text style={[st.big, r.status?.milOn && { color: c.amber }]}>{r.status ? (r.status.milOn ? 'An' : 'Aus') : 'unbekannt'}</Text>
            {r.status && <Text style={st.muted}>{r.status.dtcCount} gespeicherte(r) Fehler laut Steuergerät</Text>}
          </Block>

          <DtcList st={st} title="Gespeicherte Fehler" dtcs={r.stored} />
          <DtcList st={st} title="Ausstehende Fehler" dtcs={r.pending} hint="Einmal aufgefallen, noch nicht bestätigt." />
          <DtcList st={st} title="Permanente Fehler" dtcs={r.permanent} />

          {r.status && r.status.monitors.length > 0 && (
            <Block title="Bereitschafts-Tests" st={st}>
              {r.status.monitors.map((m) => (
                <View key={m.id} style={st.mon}>
                  <Text style={st.text}>{m.name}</Text>
                  <Text style={[st.text, { color: m.complete ? c.ok : c.amber }]}>{m.complete ? 'abgeschlossen' : 'offen'}</Text>
                </View>
              ))}
              <Text style={st.muted}>
                „Offen“ heißt nur: Das Steuergerät hat den Test seit dem letzten Löschen oder Start noch nicht gefahren.
              </Text>
            </Block>
          )}

          {(r.vin || r.calibrationIds.length > 0) && (
            <Block title="Fahrzeug" st={st}>
              {r.vin && <Text style={st.mono}>FIN {r.vin}</Text>}
              {r.calibrationIds.map((id) => (
                <Text key={id} style={st.mono}>
                  Kalibrierung {id}
                </Text>
              ))}
            </Block>
          )}

          {r.notes.length > 0 && <Text style={st.muted}>{r.notes.join('\n')}</Text>}

          <Btn label="Ergebnis teilen" onPress={drive.exportDiagnostics} />
          {drive.exportMessage && <Text style={st.warn}>{drive.exportMessage}</Text>}
        </View>
      )}

      <Panel title="Beobachtungen zu Livewerten">
        {!hasTrims && (
          <>
            <Text style={st.muted}>Kraftstoffkorrektur und Spannung werden im Profil „Diagnose“ mitgelesen.</Text>
            <Btn label="Profil Diagnose aktivieren" onPress={() => drive.selectProfile('diagnose')} style={{ alignSelf: 'flex-start' }} />
          </>
        )}
        {hasTrims && findings.length === 0 && <Text style={st.muted}>Aktuell nichts Auffälliges in den gelesenen Werten.</Text>}
        {findings.map((f: Finding, i) => (
          <Text key={i} style={[st.text, f.level === 'warn' && { color: c.amber }]}>
            {f.text}
          </Text>
        ))}
        <Text style={st.muted}>Schwellen sind Startwerte der App, keine Toyota-Angaben. Das ist keine Diagnose.</Text>
      </Panel>
    </View>
  );
}

type St = ReturnType<typeof styles>;

function Block({ title, st, children }: { title: string; st: St; children: React.ReactNode }) {
  return (
    <View style={st.block}>
      <Label>{title}</Label>
      {children}
    </View>
  );
}

function DtcList({ st, title, dtcs, hint }: { st: St; title: string; dtcs: Dtc[] | null; hint?: string }) {
  return (
    <Block title={title} st={st}>
      {dtcs === null && <Text style={st.muted}>Vom Fahrzeug nicht beantwortet.</Text>}
      {dtcs !== null && dtcs.length === 0 && <Text style={st.text}>Keine</Text>}
      {dtcs?.map((d) => (
        <View key={d.code} style={st.dtc}>
          <Text style={st.code}>{d.code}</Text>
          <Text style={st.muted}>{d.description ?? 'Keine Beschreibung im App-Katalog (Herstellercode oder unbekannt).'}</Text>
        </View>
      ))}
      {hint && dtcs && dtcs.length > 0 && <Text style={st.muted}>{hint}</Text>}
    </Block>
  );
}

const styles = themed((c: Palette) =>
  StyleSheet.create({
    stack: { gap: 16 },
    muted: { color: c.muted, fontFamily: F.body, fontSize: 13.5, lineHeight: 19 },
    warn: { color: c.amber, fontFamily: F.body, fontSize: 13.5 },
    text: { color: c.fg, fontFamily: F.body, fontSize: 14.5 },
    mono: { color: c.muted, fontFamily: F.mono, fontSize: 13 },
    big: { color: c.fg, fontFamily: F.display, fontSize: 30 },
    block: { backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: 2, padding: 14, gap: 8 },
    mon: { flexDirection: 'row', justifyContent: 'space-between', gap: 10, borderTopColor: c.line, borderTopWidth: 1, paddingVertical: 4 },
    dtc: { gap: 1, borderTopColor: c.line, borderTopWidth: 1, paddingTop: 6 },
    code: { color: c.redText, fontFamily: F.mono, fontSize: 14 },
  }),
);
