import { StatusBar } from 'expo-status-bar';
import { useKeepAwake } from 'expo-keep-awake';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import {
  DEFAULT_LIMITS,
  DIM_STEPS,
  RACE_LABELS,
  RACE_PAGES,
  adjustShift,
  isStale,
  level,
  nextDim,
  raceAlerts,
  segmentBand,
  shiftLights,
  type Level,
  type RaceLimits,
} from '../core/race';
import { TILE_META, type LiveValue } from '../state/useDrive';
import { themed } from './kit';
import { DARK, F, fmt, type Palette } from './theme';

interface Props {
  values: Record<string, LiveValue>;
  recording: boolean;
  /** Values per second arriving from the car (shows how dense the data is). */
  rate?: number | null;
  onMark: () => void;
  onExit: () => void;
}

/**
 * Full-screen, glanceable view for a phone in a holder. Shift lights on top, one big value, two medium
 * and three small ones that depend on the page. Pages and "Markieren" are big buttons at the bottom
 * (for the passenger). Tap the middle of the screen for settings.
 */
export function RaceMode({ values, recording, rate, onMark, onExit }: Props) {
  useKeepAwake();
  // A dashboard is always dark: no glare at night, and the same look in the sun as on the bench.
  const c = DARK;
  const st = styles(c);
  const { width, height } = useWindowDimensions();
  const landscape = width > height;

  const [limits, setLimits] = useState<RaceLimits>(DEFAULT_LIMITS);
  const [panel, setPanel] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [peak, setPeak] = useState<number | null>(null);
  const [pageIdx, setPageIdx] = useState(0);
  const [dim, setDim] = useState(0);
  const [markedAt, setMarkedAt] = useState(0);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const page = RACE_PAGES[pageIdx];

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  const live = (id: string) => {
    const v = values[id];
    return v && !isStale(v.t, now) ? v.value : undefined;
  };

  const rpm = live('rpm');
  const boost = live('boost');
  const throttle = live('throttle');

  useEffect(() => {
    if (boost === undefined) return;
    setPeak((p) => (p === null || boost > p ? boost : p));
  }, [boost]);

  const noData = Boolean(values.rpm) && rpm === undefined;
  const lights = shiftLights(rpm, limits);
  const flashOn = lights.flash && Math.floor(now / 150) % 2 === 0;
  const bandColor = { ok: c.ok, warn: c.amber, crit: c.red } as const;
  const levelColor: Record<Level, string> = { none: c.muted, ok: c.fg, warn: c.amber, crit: c.redText };

  const liveMap: Record<string, number | undefined> = { coolant: live('coolant'), oil_temp: live('oil_temp') };
  const alerts = raceAlerts(liveMap, limits);
  const alertOn = alerts.length > 0 && Math.floor(now / 400) % 2 === 0;

  /** Colour for a value: temperatures warn by their limits, the rest stays plain. */
  const colorOf = (id: string, v: number | undefined): string => {
    if (id === 'coolant') return levelColor[level(v, limits.coolantWarn, limits.coolantCrit)];
    if (id === 'oil_temp') return levelColor[level(v, limits.oilWarn, limits.oilCrit)];
    return v === undefined ? c.muted : c.fg;
  };

  // Sizes come from the room that is really there, so nothing overlaps on a short landscape screen.
  const mw = box?.w ?? width - 32;
  const mh = box?.h ?? height * 0.45;
  const lab = 20;
  const big = landscape
    ? Math.min((mh - lab) / 0.98, (mw * 0.56) / 2.0)
    : Math.min((mh * 0.45 - lab) / 0.98, mw / 2.1);
  const mid = landscape
    ? Math.min((mh / 2 - lab - 4) / 0.98, (mw * 0.38) / 1.7)
    : Math.min((mh * 0.26 - lab) / 0.98, mw / 2.6);
  const small = landscape ? 30 : Math.min(Math.min(width, height) * 0.115, 46);
  const pad = landscape ? 8 : 14;
  const gap = landscape ? 8 : 12;

  const label = (id: string) => {
    const r = RACE_LABELS[id];
    if (r) return `${r.name} ${r.unit}`;
    const m = TILE_META.get(id);
    return m ? (m.unit ? `${m.name} (${m.unit})` : m.name) : id;
  };
  const text = (id: string, v: number | undefined) => {
    if (v === undefined) return '–';
    const dec = id === 'rpm' ? 0 : TILE_META.get(id)?.decimals ?? 0;
    return fmt(id === 'rpm' ? Math.round(v / 10) * 10 : v, dec);
  };

  const mark = () => {
    onMark();
    setMarkedAt(Date.now());
  };
  const justMarked = now - markedAt < 1800;

  return (
    <Pressable style={[st.root, { padding: pad, gap }]} onPress={() => setPanel((p) => !p)} accessibilityLabel="Race-Modus">
      <StatusBar hidden />

      {alerts.length > 0 && (
        <View style={[st.alert, { backgroundColor: alertOn ? c.red : c.surface }]} pointerEvents="none">
          <Text style={[st.alertText, { color: alertOn ? '#fff' : c.redText }]}>{alerts.map((a) => a.text).join('   ·   ')}</Text>
        </View>
      )}

      <View style={[st.topRow, { height: landscape ? 24 : 34 }]}>
        <View style={st.lights}>
          {Array.from({ length: lights.segments }, (_, i) => {
            const on = i < lights.lit && (!lights.flash || flashOn);
            return <View key={i} style={[st.led, { backgroundColor: on ? bandColor[segmentBand(i, lights.segments)] : c.segOff }]} />;
          })}
        </View>
        <View style={st.status} pointerEvents="none">
          {typeof rate === 'number' && Number.isFinite(rate) && <Text style={st.rate}>{Math.round(rate)} Werte/s</Text>}
          {recording && <View style={st.recDot} />}
        </View>
      </View>

      <View style={[st.main, landscape && st.mainRow]} onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
        <View style={[st.rpmBox, landscape && { flex: 1.4 }]}>
          <Text style={st.label}>{label(page.big)}</Text>
          <Text
            style={[st.num, { fontSize: big, lineHeight: big * 0.98, color: page.big === 'rpm' && lights.flash ? c.redText : colorOf(page.big, live(page.big)) }]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {text(page.big, live(page.big))}
          </Text>
        </View>

        <View style={[st.side, landscape && { flex: 1 }]}>
          {page.mids.map((id) => (
            <View key={id} style={st.cell}>
              <Text style={st.label} numberOfLines={1}>
                {label(id)}
                {id === 'boost' && peak !== null ? `  ·  max ${fmt(peak, 2)}` : ''}
              </Text>
              <Text style={[st.num, { fontSize: mid, lineHeight: mid * 0.98, color: colorOf(id, live(id)) }]} numberOfLines={1} adjustsFontSizeToFit>
                {text(id, live(id))}
              </Text>
            </View>
          ))}
        </View>
      </View>

      <View style={st.throttleTrack}>
        <View style={[st.throttleFill, { width: `${Math.min(Math.max(throttle ?? 0, 0), 100)}%` }]} />
      </View>

      <View style={st.temps}>
        {page.smalls.map((id) => (
          <View key={id} style={st.temp}>
            <Text style={st.tempLabel} numberOfLines={1}>
              {label(id)}
            </Text>
            <Text style={[st.tempNum, { fontSize: small, color: colorOf(id, live(id)) }]} numberOfLines={1} adjustsFontSizeToFit>
              {text(id, live(id))}
            </Text>
          </View>
        ))}
      </View>

      <View style={[st.footer, { height: landscape ? 46 : 58 }]}>
        <View style={st.pages}>
          {RACE_PAGES.map((p, i) => (
            <Tap key={p.id} st={st} label={p.name} on={i === pageIdx} onPress={() => setPageIdx(i)} />
          ))}
        </View>
        <Pressable
          onPress={(e) => {
            e.stopPropagation();
            mark();
          }}
          style={({ pressed }) => [st.markBtn, { width: landscape ? 150 : 124 }, justMarked && { backgroundColor: c.ok, borderColor: c.ok }, pressed && { opacity: 0.8 }]}
          accessibilityRole="button"
          accessibilityLabel="Markieren"
        >
          <Text style={[st.markText, justMarked && { color: c.bg }]}>{justMarked ? 'MARKIERT' : 'MARKIEREN'}</Text>
        </Pressable>
      </View>

      {noData && (
        <View style={st.banner} pointerEvents="none">
          <Text style={st.bannerText}>KEINE AKTUELLEN DATEN</Text>
        </View>
      )}
      {dim > 0 && <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: '#000', opacity: DIM_STEPS[dim] }]} />}

      {panel && (
        <View style={st.panel}>
          <Text style={st.panelTitle}>Schaltpunkt {fmt(limits.shiftRpm)} U/min</Text>
          <View style={st.panelRow}>
            <Btn st={st} label="−500" onPress={() => setLimits((l) => adjustShift(l, -500))} />
            <Btn st={st} label="−100" onPress={() => setLimits((l) => adjustShift(l, -100))} />
            <Btn st={st} label="+100" onPress={() => setLimits((l) => adjustShift(l, 100))} />
            <Btn st={st} label="+500" onPress={() => setLimits((l) => adjustShift(l, 500))} />
          </View>
          <Text style={st.panelHint}>
            Startwerte, nicht von Toyota: Rotlicht ab Schaltpunkt, Blinken bei {fmt(limits.redlineRpm)}. Kühlmittel warnt ab {limits.coolantWarn} °C, Öl ab{' '}
            {limits.oilWarn} °C.
          </Text>
          <View style={st.panelRow}>
            <Btn st={st} label={dim === 0 ? 'Dimmen: aus' : dim === 1 ? 'Dimmen: mittel' : 'Dimmen: stark'} onPress={() => setDim(nextDim(dim))} />
            <Btn st={st} label="Spitze löschen" onPress={() => setPeak(null)} />
            <Btn st={st} label="Beenden" onPress={onExit} danger />
          </View>
        </View>
      )}

    </Pressable>
  );
}

type St = ReturnType<typeof styles>;

function Tap({ st, label, on, onPress }: { st: St; label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={(e) => {
        e.stopPropagation();
        onPress();
      }}
      style={[st.pageBtn, on && st.pageBtnOn]}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
    >
      <Text style={[st.pageText, on && st.pageTextOn]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

function Btn({ st, label, onPress, danger }: { st: St; label: string; onPress: () => void; danger?: boolean }) {
  return (
    <Pressable
      onPress={(e) => {
        e.stopPropagation();
        onPress();
      }}
      style={({ pressed }) => [st.btn, danger && st.btnDanger, pressed && { opacity: 0.8 }]}
    >
      <Text style={[st.btnText, danger && { color: st.btnDangerText.color }]}>{label}</Text>
    </Pressable>
  );
}

const styles = themed((c: Palette) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: c.bg },
    topRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    lights: { flex: 1, flexDirection: 'row', gap: 8, height: '100%', paddingHorizontal: 8 },
    led: { flex: 1, transform: [{ skewX: '-20deg' }] },
    main: { flex: 1, gap: 8 },
    mainRow: { flexDirection: 'row' },
    rpmBox: { flex: 1.2, justifyContent: 'center' },
    side: { flex: 1.4, gap: 8 },
    cell: { flex: 1, justifyContent: 'center' },
    label: { color: c.muted, fontFamily: F.bodyBold, fontSize: 13, letterSpacing: 2.2, textTransform: 'uppercase' },
    num: { color: c.fg, fontFamily: F.display, fontVariant: ['tabular-nums'] },
    throttleTrack: { height: 10, backgroundColor: c.segOff, overflow: 'hidden', transform: [{ skewX: '-20deg' }] },
    throttleFill: { height: 10, backgroundColor: c.fg },
    temps: { flexDirection: 'row', gap: 12 },
    temp: { flex: 1 },
    tempLabel: { color: c.muted, fontFamily: F.bodyBold, fontSize: 11.5, letterSpacing: 1.6, textTransform: 'uppercase' },
    tempNum: { fontFamily: F.display, fontVariant: ['tabular-nums'] },
    footer: { flexDirection: 'row', gap: 10, alignItems: 'stretch' },
    pages: { flex: 1, flexDirection: 'row', gap: 8 },
    pageBtn: { flex: 1, borderColor: c.line, borderWidth: 1, borderRadius: 2, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4, backgroundColor: c.surface },
    pageBtnOn: { borderColor: c.red, backgroundColor: c.surface2 },
    pageText: { color: c.muted, fontFamily: F.bodyBold, fontSize: 13.5, letterSpacing: 0.6 },
    pageTextOn: { color: c.fg },
    markBtn: { borderColor: c.red, borderWidth: 2, borderRadius: 2, alignItems: 'center', justifyContent: 'center', backgroundColor: c.surface },
    markText: { color: c.redText, fontFamily: F.display, fontSize: 20, letterSpacing: 1.4 },
    alert: { paddingVertical: 6, alignItems: 'center', borderColor: c.red, borderWidth: 2 },
    alertText: { fontFamily: F.display, fontSize: 26, letterSpacing: 1.5, textTransform: 'uppercase' },
    banner: { position: 'absolute', left: 0, right: 0, top: '45%', alignItems: 'center' },
    bannerText: { color: c.amber, fontFamily: F.display, fontSize: 26, letterSpacing: 2, backgroundColor: c.surface, borderColor: c.amber, borderWidth: 1, paddingHorizontal: 16, paddingVertical: 8 },
    status: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 64, justifyContent: 'flex-end' },
    rate: { color: c.muted, fontFamily: F.mono, fontSize: 12 },
    recDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: c.red },
    panel: { position: 'absolute', left: 16, right: 16, bottom: 76, backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: 2, padding: 16, gap: 12 },
    panelTitle: { color: c.fg, fontFamily: F.display, fontSize: 22, letterSpacing: 1.2, textTransform: 'uppercase' },
    panelHint: { color: c.muted, fontFamily: F.body, fontSize: 12.5 },
    panelRow: { flexDirection: 'row', gap: 8 },
    btn: { flex: 1, borderColor: c.line, borderWidth: 1, borderRadius: 2, backgroundColor: c.surface2, paddingVertical: 12, alignItems: 'center' },
    btnDanger: { borderColor: c.red },
    btnDangerText: { color: c.redText },
    btnText: { color: c.fg, fontFamily: F.bodyBold, fontSize: 15 },
  }),
);
