/**
 * Finds the controls of a page nobody described to Open Idiom: buttons, fields, choices and toggles, each
 * with the name a person would call it by. For apps that have not declared their controls, and for
 * the bookmarklet.
 *
 * The stance does not change: everything found that can be pressed or switched asks for a say-so.
 * That includes links that act instead of opening a page, such as a download.
 * An app lifts that for one control with data-openidiom-risk="runs" on the element, or with a selector
 * in `safe`. Policy still has the last word (never, off_limits, click_only, needs_say_so).
 */
import type { ApprovalInfo, ControlKind, Risk } from '../types';
import { clip } from '../text';
import type { DomControl } from './adapter';
import { linkAction } from './links';

export interface DiscoverOptions {
  /** Page id the controls belong to. */
  page: string;
  /** Where to look. Default: the body. */
  root?: Element;
  /** CSS selectors that are never touched. Usually the policy's off_limits. */
  offLimits?: string[];
  /** Selectors of buttons and toggles that may run without a say-so. */
  safe?: string[];
  /** Most controls to return. Default 30, the most an Open Idiom server takes. */
  max?: number;
}

const ALWAYS_OFF = '[data-openidiom-ui],[data-openidiom="off"],[data-private]';
const SECRET = 'input[type=password],[autocomplete^="cc-"],[autocomplete="one-time-code"],[autocomplete$="password"]';
const HIDDEN = '[hidden],[inert],[aria-hidden="true"]';
// An anchor that goes nowhere is a button somebody built out of a link.
const BUTTONS = 'button,input[type=button],input[type=submit],[role=button],[role=menuitem],a[href="#"],a[href=""],a[href^="javascript:"]';
const TOGGLES = 'input[type=checkbox],[role=switch],[role=checkbox],button[aria-pressed]';
const FIELDS = 'input,textarea,[role=textbox][contenteditable=true],[role=searchbox]';
const TEXT_TYPES = new Set(['', 'text', 'search', 'email', 'tel', 'url', 'number', 'date', 'time', 'datetime-local', 'month', 'week']);
const GROUPS = 'form,fieldset,dialog,[role=dialog],[role=form],[role=group],[role=region],section,article';
const CHROME = 'nav,header,footer,aside,[role=navigation],[role=banner],[role=contentinfo]';

/** Words in a button's name that tell the policy what pressing it means. First match wins. */
const INTENTS: [RegExp, string][] = [
  [/\b(delete|remove|erase|destroy|discard|clear all|deactivate|close account)\b/i, 'delete'],
  [/\b(pay|buy|purchase|checkout|check out|place order|order now|subscribe|donate|upgrade)\b/i, 'pay'],
  [/\b(send|post|publish|reply|tweet|comment|invite|email|message|submit)\b/i, 'send'],
  [/\b(share)\b/i, 'share'],
  [/\b(export|download)\b/i, 'export'],
  [/\b(save|update|apply|confirm|change|edit|rename|create|add|new|sign up|register|log ?out|sign ?out)\b/i, 'change'],
  [/\b(search|find|filter|sort|go)\b/i, 'filter'],
];

const ids = new WeakMap<Element, string>();
let nextId = 1;

const squash = (s: unknown, max = 120): string => clip(typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '', max);

function hit(el: Element, sel: string): boolean {
  try {
    return !!el.closest(sel);
  } catch {
    return false;
  }
}

function matches(el: Element, sel: string): boolean {
  try {
    return el.matches(sel);
  } catch {
    return false;
  }
}

function visible(el: Element): boolean {
  if (hit(el, HIDDEN)) return false;
  if (el.getClientRects().length === 0) return false;
  try {
    const view = el.ownerDocument.defaultView;
    const style = view?.getComputedStyle(el);
    if (style && (style.visibility === 'hidden' || style.visibility === 'collapse')) return false;
  } catch {
    // No styles in this frame. The box was enough.
  }
  return true;
}

/** Text of an element without what sits inside the controls nested in it. */
function ownText(el: Element, skip?: Element): string {
  let out = '';
  const walk = (node: Node): void => {
    if (node === skip) return;
    if (node.nodeType === 3) {
      out += node.nodeValue ?? '';
      return;
    }
    if (node.nodeType !== 1) return;
    const e = node as Element;
    if (matches(e, 'script,style,select,textarea,svg,[aria-hidden="true"],[hidden]')) return;
    for (const child of Array.from(e.childNodes)) walk(child);
    out += ' ';
  };
  walk(el);
  return squash(out, 160);
}

function byIds(el: Element, attr: string): string {
  const doc = el.ownerDocument;
  const refs = (el.getAttribute(attr) ?? '').split(/\s+/).filter(Boolean);
  return squash(refs.map((id) => doc.getElementById(id)?.textContent ?? '').join(' '), 160);
}

const humanize = (s: string): string => squash(s.replace(/[\[\]_\-.]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2'));

/** The name a person would use for the control, the way a screen reader works it out. */
function labelOf(el: Element, kind: ControlKind): string {
  const own = squash(el.getAttribute('data-openidiom-label'));
  if (own) return own;
  const labelled = byIds(el, 'aria-labelledby');
  if (labelled) return labelled;
  const aria = squash(el.getAttribute('aria-label'));
  if (aria) return aria;
  if (kind === 'button') {
    const text = el instanceof HTMLInputElement ? squash(el.value) : ownText(el);
    if (text) return text;
    const alt = squash(el.querySelector('img[alt]')?.getAttribute('alt'));
    if (alt) return alt;
    const svgTitle = squash(el.querySelector('svg title')?.textContent);
    if (svgTitle) return svgTitle;
  } else {
    const id = el.getAttribute('id');
    if (id) {
      for (const l of Array.from(el.ownerDocument.querySelectorAll('label[for]'))) {
        if (l.getAttribute('for') === id) {
          const text = ownText(l, el);
          if (text) return text;
        }
      }
    }
    const wrap = el.closest('label');
    if (wrap) {
      const text = ownText(wrap, el);
      if (text) return text;
    }
    if (kind === 'toggle' && !(el instanceof HTMLInputElement)) {
      const text = ownText(el);
      if (text) return text;
    }
    const placeholder = squash(el.getAttribute('placeholder') ?? el.getAttribute('aria-placeholder'));
    if (placeholder) return placeholder;
  }
  const title = squash(el.getAttribute('title'));
  if (title) return title;
  const name = el.getAttribute('name');
  return name ? humanize(name) : '';
}

/** The heading of the form, dialog or section a control sits in. */
function groupName(el: Element): string {
  let group = el.parentElement?.closest(GROUPS) ?? null;
  for (let depth = 0; group && depth < 4; depth += 1) {
    const named = squash(group.getAttribute('aria-label')) || byIds(group, 'aria-labelledby');
    if (named) return named;
    const head = group.querySelector('legend,h1,h2,h3,h4,h5,h6,[role=heading]');
    const text = head ? squash(head.textContent, 80) : '';
    if (text) return text;
    group = group.parentElement?.closest(GROUPS) ?? null;
  }
  return '';
}

function intentOf(el: Element, label: string): string | undefined {
  const own = squash(el.getAttribute('data-openidiom-intent'), 40).toLowerCase();
  if (own) return own;
  if (matches(el, 'a[href]') && linkAction(el) === 'file') return 'export';
  for (const [re, intent] of INTENTS) if (re.test(label)) return intent;
  return el instanceof HTMLInputElement && el.type === 'submit' ? 'submit' : el instanceof HTMLButtonElement && el.type === 'submit' && el.form ? 'submit' : undefined;
}

function kindOf(el: Element): ControlKind | null {
  if (el instanceof HTMLSelectElement) return el.multiple ? null : 'choice';
  if (matches(el, TOGGLES)) return 'toggle';
  if (el instanceof HTMLInputElement) {
    if (el.type === 'radio') return null;
    if (el.type === 'button' || el.type === 'submit') return 'button';
    return TEXT_TYPES.has(el.type) ? 'field' : null;
  }
  if (matches(el, BUTTONS) || (matches(el, 'a[href]') && linkAction(el))) return 'button';
  if (matches(el, FIELDS)) return 'field';
  return null;
}

function fieldValue(el: Element): string {
  if (el instanceof HTMLSelectElement) return squash(el.selectedOptions[0]?.textContent, 80);
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) return el.checked ? 'on' : 'off';
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return squash(el.value, 80);
  return '';
}

/** What a press would carry: the filled-in fields of the same form, never a secret one. */
function formValues(el: Element, offLimits: string[]): { label: string; value: string }[] {
  const form = (el as HTMLButtonElement).form ?? el.closest('form,[role=form],dialog,[role=dialog]');
  if (!form) return [];
  const out: { label: string; value: string }[] = [];
  for (const f of Array.from(form.querySelectorAll('input,select,textarea'))) {
    if (out.length >= 8) break;
    if (f === el || matches(f, SECRET) || hit(f, ALWAYS_OFF) || offLimits.some((s) => hit(f, s)) || !visible(f)) continue;
    if ((f as HTMLInputElement).readOnly === true) continue;
    const kind = kindOf(f);
    if (!kind || kind === 'button') continue;
    const value = fieldValue(f);
    const label = labelOf(f, kind);
    if (!label || !value || (kind === 'toggle' && value === 'off')) continue;
    out.push({ label: clip(label, 60), value });
  }
  return out;
}

function onScreen(el: Element): boolean {
  const view = el.ownerDocument.defaultView;
  if (!view) return false;
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.right > 0 && r.top < view.innerHeight && r.left < view.innerWidth;
}

/**
 * The controls on the page right now. Ids stay with their element for as long as it lives, so a
 * control keeps its id from one ask to the next.
 */
export function discoverControls(opts: DiscoverOptions): DomControl[] {
  const out: { control: DomControl; score: number; order: number }[] = [];
  try {
    if (typeof document === 'undefined') return [];
    const root = opts.root ?? document.body;
    if (!root) return [];
    const off = Array.isArray(opts.offLimits) ? opts.offLimits.filter((s) => typeof s === 'string' && s.trim()) : [];
    const safe = Array.isArray(opts.safe) ? opts.safe.filter((s) => typeof s === 'string' && s.trim()) : [];
    const max = Number.isFinite(opts.max) ? Math.max(0, Math.min(200, Math.floor(opts.max!))) : 30;
    const seenLabels = new Map<string, number>();
    const found = Array.from(root.querySelectorAll(`a[href],${BUTTONS},${TOGGLES},${FIELDS},select`));
    let order = 0;
    for (const el of found) {
      order += 1;
      const kind = kindOf(el);
      if (!kind) continue;
      if (hit(el, ALWAYS_OFF) || matches(el, SECRET) || off.some((s) => hit(el, s))) continue;
      if ((el as HTMLInputElement).readOnly === true || (el as HTMLInputElement).type === 'hidden') continue;
      // A button inside a button, or a menu item that is only a wrapper for one, is counted once.
      if (kind === 'button' && el.parentElement && hit(el.parentElement, 'button,[role=button]')) continue;
      if (!visible(el)) continue;
      let label = labelOf(el, kind);
      if (!label) continue;
      const group = groupName(el);
      // Two "Edit" buttons are told apart by where they are, then by their order.
      const key = `${kind}:${label.toLowerCase()}`;
      const count = (seenLabels.get(key) ?? 0) + 1;
      seenLabels.set(key, count);
      if (count > 1) label = clip(`${label} (${ordinal(count)})`, 120);

      let id = ids.get(el);
      if (!id) {
        id = `c${nextId}`;
        nextId += 1;
        ids.set(el, id);
      }
      const marked = (el.getAttribute('data-openidiom-risk') ?? '').trim();
      const trusted = marked === 'runs' || safe.some((s) => matches(el, s));
      const risk: Risk = kind === 'field' || kind === 'choice' ? 'runs' : marked === 'clickOnly' ? 'clickOnly' : trusted ? 'runs' : 'asks';
      const control: DomControl = { id, page: opts.page, kind, label, risk, el };
      if (group && group.toLowerCase() !== label.toLowerCase()) control.about = clip(`In "${group}".`, 120);
      const intent = kind === 'button' || kind === 'toggle' ? intentOf(el, label) : undefined;
      if (intent) control.intent = intent;
      if (kind === 'button' || kind === 'toggle') {
        const name = label;
        const verb = kind === 'toggle' ? 'Switch' : intent === 'export' && matches(el, 'a[href]') ? 'Download' : 'Press';
        control.describe = (): Partial<ApprovalInfo> => {
          const values = formValues(el, off);
          const where = group ? `In "${group}". ` : '';
          const detail = `${where}${values.map((v) => `${v.label}: ${v.value}.`).join(' ')}`.trim();
          return {
            title: `${verb} "${clip(name, 120)}"?`,
            detail: detail || 'Open Idiom found this control on the page. Nobody has marked it as safe, so it waits for you.',
            snap: JSON.stringify([name, values]),
          };
        };
      }
      // When a page has more controls than fit, the page's own content beats its menus and footer,
      // an open dialog beats everything, and what is on screen beats what is not.
      const score = (hit(el, 'dialog[open],[role=dialog],[aria-modal="true"]') ? 8 : 0) + (hit(el, CHROME) ? 0 : 4) + (onScreen(el) ? 2 : 0) + (hit(el, 'form,[role=form],main,[role=main]') ? 1 : 0);
      out.push({ control, score, order });
    }
    out.sort((a, b) => b.score - a.score || a.order - b.order);
    return out.slice(0, max).sort((a, b) => a.order - b.order).map((x) => x.control);
  } catch {
    // An odd page gives what was found so far, in document order.
    return out.sort((a, b) => a.order - b.order).map((x) => x.control);
  }
}

function ordinal(n: number): string {
  const words = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
  return words[n] ?? `number ${n}`;
}
