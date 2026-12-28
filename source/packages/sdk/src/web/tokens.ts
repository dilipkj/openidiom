export const INK = '#191916';
export const PAPER = '#FCFBF7';

/**
 * Three colours, kept for callers that pass their own. The orb is drawn in one solid colour, the middle one,
 * so every built-in theme repeats its signal colour.
 */
export type ThemeStops = [string, string, string];

export interface Theme {
  name: string;
  /** The orb, and every mark the brand makes. One solid colour, no gradient. */
  signal: string;
  /** Text and focus colour. At least 4.5 to 1 on white and on the theme's paper. */
  accent: string;
  /** The signal colour on a dark surface. */
  reverse: string;
  /** Behind a control that is hovered or open. */
  wash: string;
  /** Behind a phrase worth noticing. */
  mark: string;
  paper: string;
  ink: string;
  /** The signal colour three times. See ThemeStops. */
  stops: ThemeStops;
}

function theme(name: string, signal: string, accent: string, paper: string, ink: string, reverse: string, wash: string, mark: string): Theme {
  return { name, signal, accent, reverse, wash, mark, paper, ink, stops: [signal, signal, signal] };
}

export const DEFAULT_THEME = 'cobalt';

export const THEMES: Record<string, Theme> = {
  cobalt: theme('Cobalt', '#3157EC', '#2846C6', '#F8FAFF', '#14192E', '#95B1FF', '#DDE7FF', '#B4EAF5'),
  vermilion: theme('Vermilion', '#E63C17', '#C33313', '#FCFBF7', '#191916', '#FF8667', '#FFE3D7', '#FFDB93'),
  oxide: theme('Oxide', '#B84A30', '#953923', '#FCFAF5', '#261F1A', '#FF9B7D', '#F6E4D9', '#F9DC98'),
  olive: theme('Olive', '#65713F', '#47552A', '#FAFAF5', '#20251D', '#BACD95', '#E9EEDC', '#F4DB91'),
  petrol: theme('Petrol', '#28616B', '#194A54', '#F7F9F8', '#162A2D', '#9BCDD1', '#E0ECEE', '#F1D48D'),
  juniper: theme('Juniper', '#00826D', '#006959', '#F8FBF6', '#102B25', '#60DBBC', '#CEEDE3', '#FFE58E'),
};

/** The names themes had before. Apps and browsers that saved one get the nearest of today's. */
const OLD_NAMES: Record<string, string> = {
  honey: 'vermilion', aurora: 'cobalt', ocean: 'cobalt', blossom: 'oxide', moss: 'juniper', graphite: 'petrol',
};

/** Today's id for a theme, old names included. Null when there is no such theme. */
export function themeId(id: unknown): string | null {
  if (typeof id !== 'string') return null;
  if (Object.hasOwn(THEMES, id)) return id;
  return Object.hasOwn(OLD_NAMES, id) ? OLD_NAMES[id]! : null;
}

/** A theme by its id. An unknown id gives the default theme. */
export function themeOf(id: string): Theme {
  return THEMES[themeId(id) ?? DEFAULT_THEME]!;
}

/** The colours to hand the orb. An unknown id gives the default theme. */
export function themeStops(id: string, dark = false): ThemeStops {
  const t = themeOf(id);
  const c = dark ? t.reverse : t.signal;
  return [c, c, c];
}

/** Sets --openidiom-g1, -g2, -g3, -accent, -reverse, -wash and -mark on the host. An unknown id gives the default theme. */
export function applyTheme(host: ElementCSSInlineStyle, id: string): void {
  const t = themeOf(id);
  const set = (name: string, value: string): void => host.style.setProperty(`--openidiom-${name}`, value);
  t.stops.forEach((c, i) => set(`g${i + 1}`, c));
  set('accent', t.accent);
  set('reverse', t.reverse);
  set('wash', t.wash);
  set('mark', t.mark);
}
