/**
 * Reads an app's look off its own page, so a slate can be drawn to match: fonts, the page and card
 * grounds, corners, lines, table heads and the main button. It only reads computed styles.
 */

export interface SlateLook {
  font: string;
  size: string;
  ink: string;
  muted: string;
  page: string;
  card: string;
  border: string;
  radius: string;
  shadow: string;
  line: string;
  /** The app's main button, also used for bars and timeline dots. */
  accent: string;
  onAccent: string;
  buttonRadius: string;
  titleSize: string;
  titleWeight: string;
  titleSpacing: string;
  headSize: string;
  headWeight: string;
  headFont: string;
  thSize: string;
  thWeight: string;
  thCase: string;
  thSpacing: string;
}

export const PLAIN_LOOK: SlateLook = {
  font: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  size: '14px',
  ink: '#191916',
  muted: '#606A79',
  page: '#F3F4F6',
  card: '#FFFFFF',
  border: '1px solid #DFE3E9',
  radius: '12px',
  shadow: 'none',
  line: '#E6E8ED',
  accent: '#191916',
  onAccent: '#FFFFFF',
  buttonRadius: '10px',
  titleSize: '24px',
  titleWeight: '700',
  titleSpacing: 'normal',
  headSize: '16px',
  headWeight: '650',
  headFont: 'inherit',
  thSize: '12.5px',
  thWeight: '600',
  thCase: 'none',
  thSpacing: 'normal',
};

type Rgb = [number, number, number, number];

function rgb(value: string): Rgb | null {
  const m = /^rgba?\(([\d.]+),? ([\d.]+),? ([\d.]+)(?:,? ?\/? ?([\d.]+))?\)$/.exec(value);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : null;
}

const solid = (value: string): boolean => (rgb(value)?.[3] ?? 0) > 0.95;

function luminance([r, g, b]: Rgb): number {
  const f = (c: number): number => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrast(a: string, b: string): number {
  const [x, y] = [rgb(a), rgb(b)];
  if (!x || !y) return 1;
  const [l, m] = [luminance(x), luminance(y)];
  return (Math.max(l, m) + 0.05) / (Math.min(l, m) + 0.05);
}

function most<T>(items: T[], key: (item: T) => string): T | undefined {
  const counts = new Map<string, { item: T; n: number }>();
  for (const item of items) {
    const at = counts.get(key(item));
    if (at) at.n++;
    else counts.set(key(item), { item, n: 1 });
  }
  return [...counts.values()].sort((a, b) => b.n - a.n)[0]?.item;
}

const MAX_LOOKED = 700;

export function readLook(root: Element, own: Partial<SlateLook> = {}): SlateLook {
  const look = { ...PLAIN_LOOK };
  const win = root.ownerDocument.defaultView;
  if (!win) return { ...look, ...own };
  const css = (el: Element): CSSStyleDeclaration => win.getComputedStyle(el);
  const base = css(root);
  look.font = base.fontFamily || look.font;
  look.size = base.fontSize || look.size;

  for (let el: Element | null = root; el; el = el.parentElement) {
    if (solid(css(el).backgroundColor)) {
      look.page = css(el).backgroundColor;
      break;
    }
    if (!el.parentElement) look.page = 'rgb(255, 255, 255)';
  }
  if (contrast(base.color, look.page) >= 4.5) look.ink = base.color;
  else look.ink = (rgb(look.page) && luminance(rgb(look.page)!) < 0.3) ? 'rgb(245, 246, 248)' : 'rgb(20, 22, 31)';

  const all = Array.from(root.querySelectorAll('*'))
    .filter((el) => !el.closest('[data-openidiom-ui]'))
    .slice(0, MAX_LOOKED);

  // A card is a raised or outlined ground of some size. The app's most common one is its style. An app
  // with neither may set cards apart by their ground alone, with round corners on a tinted page.
  const isCard = (flat: boolean) => (el: Element): boolean => {
    const s = css(el);
    if (!solid(s.backgroundColor) || /^(TR|TD|TH|INPUT|SELECT|TEXTAREA|BUTTON|A)$/.test(el.tagName)) return false;
    const framed = (parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none' && parseFloat(s.borderLeftWidth) > 0) || s.boxShadow !== 'none';
    if (flat ? s.backgroundColor === look.page || !(parseFloat(s.borderTopLeftRadius) > 0) : !framed) return false;
    const box = el.getBoundingClientRect();
    return box.width >= 180 && box.height >= 56 && contrast(look.ink, s.backgroundColor) >= 4.5;
  };
  const framedCards = all.filter(isCard(false));
  const cards = framedCards.length ? framedCards : all.filter(isCard(true));
  const card = most(cards, (el) => {
    const s = css(el);
    return [s.backgroundColor, s.borderTopLeftRadius, s.boxShadow, s.borderTopWidth, s.borderTopColor].join('|');
  });
  if (card) {
    const s = css(card);
    look.card = s.backgroundColor;
    look.radius = s.borderTopLeftRadius;
    look.shadow = s.boxShadow;
    look.border = parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none' ? `${s.borderTopWidth} solid ${s.borderTopColor}` : '1px solid transparent';
    if (parseFloat(s.borderTopWidth) > 0) look.line = s.borderTopColor;
    else if (!framedCards.length) look.line = `color-mix(in srgb, ${look.ink} 12%, transparent)`;
  } else {
    look.card = look.page;
    look.border = `1px solid color-mix(in srgb, ${look.ink} 14%, transparent)`;
    look.line = `color-mix(in srgb, ${look.ink} 12%, transparent)`;
  }

  const h1 = all.find((el) => el.tagName === 'H1');
  if (h1) {
    const s = css(h1);
    look.titleSize = `${Math.min(34, Math.max(18, parseFloat(s.fontSize) || 24))}px`;
    look.titleWeight = s.fontWeight;
    look.titleSpacing = s.letterSpacing;
    look.headFont = s.fontFamily;
  }
  const h2 = most(all.filter((el) => el.tagName === 'H2' && parseFloat(css(el).fontSize) >= parseFloat(look.size)), (el) => css(el).fontSize) ?? all.find((el) => el.tagName === 'H2');
  if (h2) {
    const s = css(h2);
    look.headSize = `${Math.min(22, Math.max(13, parseFloat(s.fontSize) || 16))}px`;
    look.headWeight = s.fontWeight;
  }

  const th = all.find((el) => el.tagName === 'TH' && !!el.textContent?.trim());
  if (th) {
    const s = css(th);
    look.thSize = s.fontSize;
    look.thWeight = s.fontWeight;
    look.thCase = s.textTransform;
    look.thSpacing = s.letterSpacing;
  }
  const td = all.find((el) => el.tagName === 'TD' && parseFloat(css(el).borderBottomWidth) > 0);
  if (td) look.line = css(td).borderBottomColor;
  // The app's quiet text: the faintest colour it uses more than once that can still be read.
  const tones = new Map<string, number>();
  for (const el of all) {
    if (!/^(P|SPAN|SMALL|TIME|DT|LABEL|TH|TD|LI|DIV)$/.test(el.tagName) || !Array.from(el.childNodes).some((n) => n.nodeType === 3 && !!n.textContent?.trim())) continue;
    const color = css(el).color;
    // A green tag or a red warning is a signal, not quiet text.
    const [r, g, b] = rgb(color) ?? [0, 0, 255];
    if (Math.max(r, g, b) - Math.min(r, g, b) > 60) continue;
    if (contrast(color, look.card) >= 4.5 && contrast(color, look.page) >= 4.5) tones.set(color, (tones.get(color) ?? 0) + 1);
  }
  look.muted = [...tones].filter(([, n]) => n > 1).sort(([a], [b]) => contrast(a, look.card) - contrast(b, look.card))[0]?.[0] ?? look.ink;

  // The main button is the one with the strongest fill. Without one, the ink does the job.
  const buttons = Array.from(root.ownerDocument.querySelectorAll('button,[role=button],input[type=submit],a[class*=btn],a[class*=button]'))
    .filter((el) => !el.closest('[data-openidiom-ui]') && el.getClientRects().length > 0)
    .slice(0, 80);
  const main = buttons
    .map((el) => ({ el, c: contrast(css(el).backgroundColor, look.card) * (solid(css(el).backgroundColor) ? 1 : 0) }))
    .filter((b) => b.c >= 3 && contrast(css(b.el).color, css(b.el).backgroundColor) >= 3)
    .sort((a, b) => b.c - a.c)[0]?.el;
  if (main) {
    const s = css(main);
    look.accent = s.backgroundColor;
    look.onAccent = s.color;
    look.buttonRadius = s.borderTopLeftRadius;
  } else {
    look.accent = look.ink;
    look.onAccent = look.page;
    const any = buttons[0];
    if (any) look.buttonRadius = css(any).borderTopLeftRadius;
  }
  return { ...look, ...own };
}
