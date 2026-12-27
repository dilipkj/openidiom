export const INK = '#14161F';
export const PAPER = '#F3F4F6';

export type ThemeStops = [string, string, string];

export interface Theme {
  name: string;
  /** Light to deep. The orb runs them from its top left to its bottom right. */
  stops: ThemeStops;
  /** Text and focus colour. At least 4.5 to 1 on white. */
  accent: string;
}

export const DEFAULT_THEME = 'honey';

export const THEMES: Record<string, Theme> = {
  honey: { name: 'Honey', stops: ['#FFB54A', '#FF7A59', '#C2356F'], accent: '#C2356F' },
  aurora: { name: 'Aurora', stops: ['#2DD4BF', '#3B82F6', '#8B5CF6'], accent: '#6D45D6' },
  ocean: { name: 'Ocean', stops: ['#6CCBFF', '#2F86F6', '#1E40AF'], accent: '#1D4ED8' },
  blossom: { name: 'Blossom', stops: ['#FF9EC4', '#F0469B', '#9B3FD1'], accent: '#B4237A' },
  moss: { name: 'Moss', stops: ['#A9DB45', '#4CB85C', '#1F7A4D'], accent: '#1F7A4D' },
  graphite: { name: 'Graphite', stops: ['#C5CAD3', '#6B7385', '#23262F'], accent: '#3B4150' },
};

function themeOf(id: string): Theme {
  return (Object.hasOwn(THEMES, id) ? THEMES[id] : undefined) ?? THEMES[DEFAULT_THEME]!;
}

/** The three gradient stops of a theme. An unknown id gives the default theme. */
export function themeStops(id: string): ThemeStops {
  const [a, b, c] = themeOf(id).stops;
  return [a, b, c];
}

/** Sets --openidiom-g1, --openidiom-g2, --openidiom-g3 and --openidiom-accent on the host. An unknown id gives the default theme. */
export function applyTheme(host: ElementCSSInlineStyle, id: string): void {
  const theme = themeOf(id);
  host.style.setProperty('--openidiom-g1', theme.stops[0]);
  host.style.setProperty('--openidiom-g2', theme.stops[1]);
  host.style.setProperty('--openidiom-g3', theme.stops[2]);
  host.style.setProperty('--openidiom-accent', theme.accent);
}
