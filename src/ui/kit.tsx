import { type ReactNode, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

import { F, useTheme, type Palette } from './theme';

const SKEW = [{ skewX: '-20deg' }] as const;

function makeStyles(c: Palette) {
  return StyleSheet.create({
    panel: { backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: 2, paddingVertical: 14, paddingHorizontal: 16, gap: 8 },
    panelHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    slash: { color: c.redText, fontFamily: F.display, fontSize: 18, transform: [{ skewX: '-12deg' }] },
    panelTitle: { color: c.fg, fontFamily: F.display, fontSize: 17, letterSpacing: 1.7, textTransform: 'uppercase' },
    label: { color: c.muted, fontFamily: F.bodyBold, fontSize: 11, letterSpacing: 1.8, textTransform: 'uppercase' },
    tag: { borderColor: c.line, borderWidth: 1, borderRadius: 2, paddingHorizontal: 10, paddingVertical: 4, flexDirection: 'row', alignItems: 'center', gap: 7 },
    tagText: { fontFamily: F.bodyBold, fontSize: 11, letterSpacing: 1.3, textTransform: 'uppercase' },
    dot: { width: 7, height: 7, borderRadius: 4 },
    btn: { borderColor: c.line, borderWidth: 1, borderRadius: 2, backgroundColor: c.surface2, paddingVertical: 11, paddingHorizontal: 16, alignItems: 'center' },
    btnText: { color: c.fg, fontFamily: F.bodyBold, fontSize: 15, letterSpacing: 0.3 },
    btnRed: { backgroundColor: c.red, borderColor: c.red },
    btnRedText: { color: c.redInk },
    btnGhost: { backgroundColor: 'transparent' },
    pressed: { opacity: 0.8, transform: [{ translateY: 1 }] },
    disabled: { opacity: 0.45 },
    chip: { borderColor: c.line, borderWidth: 1, borderRadius: 2, paddingVertical: 8, paddingHorizontal: 14 },
    chipOn: { backgroundColor: c.red, borderColor: c.red },
    chipText: { color: c.muted, fontFamily: F.bodyBold, fontSize: 14, letterSpacing: 0.4 },
    chipTextOn: { color: c.redInk },
    markBar: { width: 7, height: 26, backgroundColor: c.fg, transform: [...SKEW] },
    markBarRed: { width: 12, backgroundColor: c.red },
    segs: { flexDirection: 'row', gap: 4, paddingHorizontal: 7 },
    seg: { flex: 1, height: 20, backgroundColor: c.segOff, transform: [...SKEW] },
  });
}

export function useKit() {
  const { c, dark } = useTheme();
  const s = useMemo(() => makeStyles(c), [c]);
  return { c, dark, s };
}

/** Panel with the red slash before its title. */
export function Panel({ title, children, style }: { title?: string; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { s } = useKit();
  return (
    <View style={[s.panel, style]}>
      {title ? (
        <View style={s.panelHead}>
          <Text style={s.slash}>/</Text>
          <Text style={s.panelTitle} accessibilityRole="header">
            {title}
          </Text>
        </View>
      ) : null}
      {children}
    </View>
  );
}

export function Label({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const { s } = useKit();
  return <Text style={[s.label, style]}>{children}</Text>;
}

export function Tag({ children, tone }: { children: ReactNode; tone?: 'ok' | 'amber' | 'muted' }) {
  const { c, s } = useKit();
  const color = tone === 'ok' ? c.ok : tone === 'amber' ? c.amber : c.muted;
  return (
    <View style={[s.tag, { borderColor: tone ? color : c.line }]}>
      <Text style={[s.tagText, { color }]}>{children}</Text>
    </View>
  );
}

export function ConnTag({ on, label }: { on: boolean; label: string }) {
  const { c, s } = useKit();
  const color = on ? c.ok : c.muted;
  return (
    <View style={[s.tag, { borderColor: c.line }]}>
      <View style={[s.dot, { backgroundColor: color }]} />
      <Text style={[s.tagText, { color: c.muted }]}>{label}</Text>
    </View>
  );
}

export function Btn({
  label,
  onPress,
  variant = 'default',
  disabled,
  style,
}: {
  label: string;
  onPress: () => void;
  variant?: 'default' | 'red' | 'ghost';
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { s } = useKit();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.btn, variant === 'red' && s.btnRed, variant === 'ghost' && s.btnGhost, pressed && s.pressed, disabled && s.disabled, style]}
    >
      <Text style={[s.btnText, variant === 'red' && s.btnRedText]}>{label}</Text>
    </Pressable>
  );
}

export function Chip({ label, on, onPress, disabled }: { label: string; on: boolean; onPress: () => void; disabled?: boolean }) {
  const { s } = useKit();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.chip, on && s.chipOn, pressed && s.pressed, disabled && s.disabled]}
    >
      <Text style={[s.chipText, on && s.chipTextOn]}>{label}</Text>
    </Pressable>
  );
}

/** The brand mark: one red and one white slanted bar. */
export function Mark() {
  const { s } = useKit();
  return (
    <View style={{ flexDirection: 'row', gap: 4 }} accessibilityElementsHidden>
      <View style={[s.markBar, s.markBarRed]} />
      <View style={s.markBar} />
    </View>
  );
}

/** Row of slanted segments. `lit` segments are filled; `colorOf` picks the colour of segment i. */
export function Segments({ count, lit, colorOf, height }: { count: number; lit: number; colorOf?: (i: number) => string; height?: number }) {
  const { c, s } = useKit();
  return (
    <View style={s.segs} accessibilityElementsHidden>
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={[s.seg, height ? { height } : null, i < lit && { backgroundColor: colorOf ? colorOf(i) : c.fg }]} />
      ))}
    </View>
  );
}

/** Mini trend line drawn from thin bars; no chart library needed. */
export function Spark({ values, color }: { values: number[]; color: string }) {
  if (values.length < 2) return <View style={{ height: 26 }} />;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: 26, gap: 1 }}>
      {values.map((v, i) => (
        <View key={i} style={{ flex: 1, height: 3 + ((v - lo) / span) * 23, backgroundColor: color, opacity: 0.55 + 0.4 * (i / values.length) }} />
      ))}
    </View>
  );
}

/** Build a StyleSheet once per palette (there are only two). */
export function themed<T>(build: (c: Palette) => T): (c: Palette) => T {
  const cache = new WeakMap<Palette, T>();
  return (c) => {
    let v = cache.get(c);
    if (!v) {
      v = build(c);
      cache.set(c, v);
    }
    return v;
  };
}
