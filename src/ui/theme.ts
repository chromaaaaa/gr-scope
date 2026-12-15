import { useColorScheme } from 'react-native';

/** Black / white / red palette from the demo. Light and dark follow the system setting. */
export interface Palette {
  bg: string;
  surface: string;
  surface2: string;
  line: string;
  fg: string;
  muted: string;
  /** Fill: active chips, red lights, recording. */
  red: string;
  redInk: string;
  /** Red as text on the page background. */
  redText: string;
  /** Warning: value outside the plausible range. */
  amber: string;
  ok: string;
  segOff: string;
}

export const DARK: Palette = {
  bg: '#09090a',
  surface: '#131315',
  surface2: '#1b1b1e',
  line: '#2b2b30',
  fg: '#f5f5f3',
  muted: '#a0a0a8',
  red: '#eb0a1e',
  redInk: '#ffffff',
  redText: '#ff5560',
  amber: '#ffb02e',
  ok: '#35c77a',
  segOff: '#232327',
};

export const LIGHT: Palette = {
  bg: '#eeeeef',
  surface: '#ffffff',
  surface2: '#f4f4f5',
  line: '#d5d5d9',
  fg: '#111113',
  muted: '#55555c',
  red: '#d10a1a',
  redInk: '#ffffff',
  redText: '#c4000f',
  amber: '#a85d00',
  ok: '#12803f',
  segOff: '#dcdce0',
};

export function useTheme(): { c: Palette; dark: boolean } {
  const dark = useColorScheme() !== 'light';
  return { c: dark ? DARK : LIGHT, dark };
}

/** Font family names as registered in `fonts.ts`. */
export const F = {
  display: 'SairaCondensed_700Bold',
  body: 'Saira_400Regular',
  bodyBold: 'Saira_600SemiBold',
  mono: 'JetBrainsMono_400Regular',
} as const;

/** German number formatting: decimal comma, thousands dot only above 9999. */
export function fmt(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'n/a';
  return v.toFixed(digits).replace('.', ',');
}

/** Local time of day, as the driver sees it on the clock. */
export const clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 8);
