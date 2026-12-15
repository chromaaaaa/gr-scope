import { StatusBar } from 'expo-status-bar';
import { useKeepAwake } from 'expo-keep-awake';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import {
  DEFAULT_LIMITS,
  adjustShift,
  isStale,
  level,
  segmentBand,
  shiftLights,
  type Level,
  type RaceLimits,
} from '../core/race';
import type { LiveValue } from '../state/useDrive';
import { useKit, themed } from './kit';
import { F, fmt, type Palette } from './theme';

interface Props {
  values: Record<string, LiveValue>;
  recording: boolean;
  onMark: () => void;
  onExit: () => void;
}

/**
 * Full-screen, glanceable view: rpm with shift lights, boost with peak hold,
 * speed, throttle, and the temperatures. Tap anywhere to open the controls.
 */
export function RaceMode({ values, recording, onMark, onExit }: Props) {
  useKeepAwake();
  const { c } = useKit();
  const st = styles(c);
  const { width, height } = useWindowDimensions();
  const landscape = width > height;

  const [limits, setLimits] = useState<RaceLimits>(DEFAULT_LIMITS);
  const [panel, setPanel] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [peak, setPeak] = useState<number | null>(null);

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
  const speed = live('speed');
  const throttle = live('throttle');
  const coolant = live('coolant');
  const oil = live('oil_temp');
  const iat = live('iat');

  useEffect(() => {
    if (boost === undefined) return;
    setPeak((p) => (p === null || boost > p ? boost : p));
  }, [boost]);

  const noData = Boolean(values.rpm) && rpm === undefined;
  const lights = shiftLights(rpm, limits);
  const flashOn = lights.flash && Math.floor(now / 150) % 2 === 0;
  const bandColor = { ok: c.ok, warn: c.amber, crit: c.red } as const;
  const levelColor: Record<Level, string> = { none: c.muted, ok: c.fg, warn: c.amber, crit: c.redText };

  const big = Math.min(width, height) * (landscape ? 0.46 : 0.36);
  const mid = Math.min(width, height) * (landscape ? 0.24 : 0.2);

  return (
    <Pressable style={st.root} onPress={() => setPanel((p) => !p)} accessibilityLabel="Race-Modus">
      <StatusBar hidden />

      <View style={st.lights}>
        {Array.from({ length: lights.segments }, (_, i) => {
          const on = i < lights.lit && (!lights.flash || flashOn);
          return <View key={i} style={[st.led, { backgroundColor: on ? bandColor[segmentBand(i, lights.segments)] : c.segOff }]} />;
        })}
      </View>

      <View style={[st.main, landscape && st.mainRow]}>
        <View style={[st.rpmBox, landscape && { flex: 1.4 }]}>
          <Text style={st.label}>U/min</Text>
          <Text style={[st.num, { fontSize: big, lineHeight: big * 0.98, color: lights.flash ? c.redText : c.fg }]} numberOfLines={1} adjustsFontSizeToFit>
            {rpm === undefined ? '–' : fmt(Math.round(rpm / 10) * 10)}
          </Text>
        </View>

        <View style={[st.side, landscape && { flex: 1 }]}>
          <View style={st.cell}>
            <Text style={st.label}>Ladedruck bar{peak !== null ? `  ·  max ${fmt(peak, 2)}` : ''}</Text>
            <Text style={[st.num, { fontSize: mid, lineHeight: mid * 0.98 }]} numberOfLines={1} adjustsFontSizeToFit>
              {boost === undefined ? '–' : fmt(boost, 2)}
            </Text>
          </View>
          <View style={st.cell}>
            <Text style={st.label}>km/h</Text>
            <Text style={[st.num, { fontSize: mid, lineHeight: mid * 0.98 }]} numberOfLines={1} adjustsFontSizeToFit>
              {speed === undefined ? '–' : fmt(speed)}
            </Text>
          </View>
        </View>
      </View>

      <View style={st.throttleTrack}>
        <View style={[st.throttleFill, { width: `${Math.min(Math.max(throttle ?? 0, 0), 100)}%` }]} />
      </View>

      <View style={st.temps}>
        <Temp st={st} color={levelColor[level(coolant, limits.coolantWarn, limits.coolantCrit)]} label="Kühlmittel" value={coolant} />
        <Temp st={st} color={levelColor[level(oil, limits.oilWarn, limits.oilCrit)]} label="Öl" value={oil} />
        <Temp st={st} color={levelColor[iat === undefined ? 'none' : 'ok']} label="Ansaugluft" value={iat} />
      </View>

      {noData && (
        <View style={st.banner}>
          <Text style={st.bannerText}>KEINE AKTUELLEN DATEN</Text>
        </View>
      )}
      {recording && <View style={st.recDot} />}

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
            Startwerte, nicht von Toyota: Rotlicht ab Schaltpunkt, Blinken bei {fmt(limits.redlineRpm)}. Kühlmittel warnt ab{' '}
            {limits.coolantWarn} °C, Öl ab {limits.oilWarn} °C.
          </Text>
          <View style={st.panelRow}>
            <Btn st={st} label="Spitze löschen" onPress={() => setPeak(null)} />
            <Btn st={st} label="Markieren" onPress={onMark} />
            <Btn st={st} label="Beenden" onPress={onExit} danger />
          </View>
        </View>
      )}
    </Pressable>
  );
}

type St = ReturnType<typeof styles>;

function Temp({ st, label, value, color }: { st: St; label: string; value: number | undefined; color: string }) {
  return (
    <View style={st.temp}>
      <Text style={st.tempLabel}>{label}</Text>
      <Text style={[st.tempNum, { color }]}>{value === undefined ? '–' : `${fmt(value)}°`}</Text>
    </View>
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
    root: { flex: 1, backgroundColor: c.bg, paddingHorizontal: 16, paddingVertical: 14, gap: 14 },
    lights: { flexDirection: 'row', gap: 8, height: 34, paddingHorizontal: 8 },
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
    tempLabel: { color: c.muted, fontFamily: F.bodyBold, fontSize: 12, letterSpacing: 2, textTransform: 'uppercase' },
    tempNum: { fontFamily: F.display, fontSize: 40, fontVariant: ['tabular-nums'] },
    banner: { position: 'absolute', left: 0, right: 0, top: '45%', alignItems: 'center' },
    bannerText: { color: c.amber, fontFamily: F.display, fontSize: 26, letterSpacing: 2, backgroundColor: c.surface, borderColor: c.amber, borderWidth: 1, paddingHorizontal: 16, paddingVertical: 8 },
    recDot: { position: 'absolute', top: 56, right: 20, width: 12, height: 12, borderRadius: 6, backgroundColor: c.red },
    panel: { position: 'absolute', left: 16, right: 16, bottom: 16, backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: 2, padding: 16, gap: 12 },
    panelTitle: { color: c.fg, fontFamily: F.display, fontSize: 22, letterSpacing: 1.2, textTransform: 'uppercase' },
    panelHint: { color: c.muted, fontFamily: F.body, fontSize: 12.5 },
    panelRow: { flexDirection: 'row', gap: 8 },
    btn: { flex: 1, borderColor: c.line, borderWidth: 1, borderRadius: 2, backgroundColor: c.surface2, paddingVertical: 12, alignItems: 'center' },
    btnDanger: { borderColor: c.red },
    btnDangerText: { color: c.redText },
    btnText: { color: c.fg, fontFamily: F.bodyBold, fontSize: 15 },
  }),
);
