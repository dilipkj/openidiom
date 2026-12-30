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
import { toolkitHints } from './toolkits';
import type { ToolkitHint } from './toolkits';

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
  /** Names for controls the page gives no name to, by CSS selector. They win over what the page says. */
  names?: Record<string, string>;
}

/**
 * Why a control cannot be used. no-name: nothing on the page says what it is. dropdown: it draws its own
 * list, and only its library could set it. frame: it is a page from another site, which cannot be read.
 */
export type GapReason = 'no-name' | 'dropdown' | 'frame';

export interface ControlGap {
  why: GapReason;
  kind: ControlKind | 'frame';
  /** A selector that finds this one element, inside its own frame when it is in one. */
  selector: string;
  el: Element;
  /** The section it is in. */
  near?: string;
  /** What the page calls it in code, such as the file name of its picture. A hint for a person, never used as a name. */
  hint?: string;
}

export interface ControlSurvey {
  controls: DomControl[];
  /** Controls named only by the words beside them. Usually right, and worth a look. */
  guessed: DomControl[];
  gaps: ControlGap[];
  /** Same-site frames whose controls were found. The words inside them are not read. */
  frames: number;
}

/** The menu links a view adds look like the app's own, but there are asks for them already. */
const ALWAYS_OFF = '[data-openidiom-ui],[data-openidiom-slate-link],[data-openidiom-slate-new],[data-openidiom="off"],[data-private]';
const SECRET = 'input[type=password],[autocomplete^="cc-"],[autocomplete="one-time-code"],[autocomplete$="password"]';
const HIDDEN = '[hidden],[inert],[aria-hidden="true"]';
// An anchor that goes nowhere is a button somebody built out of a link.
const BUTTONS = 'button,input[type=button],input[type=submit],input[type=image],[role=button],[role=menuitem],[role=tab],a[href="#"],a[href=""],a[href^="javascript:"]';
const RADIOS = 'input[type=radio],[role=radio],[role=menuitemradio]';
const DROPDOWNS = '[role=combobox],[role=listbox]';
/** Anything the page made clickable in its own markup. */
const CLICKS = '[onclick]';
const NOT_CLICKS = 'html,body,form,label,input,select,textarea,option';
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

/** Text that is code, not a word a person would say: "ctl00$Main$txt01". */
const isCode = (s: string): boolean => /[$:%{}<>\\]|\d{2,}|ctl\d/.test(s) || !/\p{L}{3}/u.test(s);

/** Everything on the page that can hold a value or be pressed. Words between two of these belong to one of them. */
const ANY_CONTROL = `input:not([type=hidden]),select,textarea,button,a[href],label,[role=button],[role=radio],[role=checkbox],${DROPDOWNS},${CLICKS}`;
/** Words further away than the row, form or paragraph are about something else. */
const ROWS = 'tr,li,p,dd,form,fieldset,body,html,[role=row]';

/**
 * The words right before or after a control, as in a table with the name in one cell and the field in the
 * next. Only for things that hold a value: a wrong name on a button would put a wrong name on its approval card.
 */
function wordsBeside(el: Element, side: 'before' | 'after'): string {
  let at: Element | null = el;
  for (let up = 0; at && up < 5; up += 1) {
    let text = '';
    for (let n = side === 'before' ? at.previousSibling : at.nextSibling; n; n = side === 'before' ? n.previousSibling : n.nextSibling) {
      let words = '';
      if (n.nodeType === 3) words = squash(n.nodeValue);
      else if (n.nodeType === 1) {
        const e = n as Element;
        if (matches(e, ANY_CONTROL) || e.querySelector(ANY_CONTROL)) break;
        if (!matches(e, HIDDEN)) words = ownText(e);
      }
      if (words) text = side === 'before' ? `${words} ${text}` : `${text} ${words}`;
      // The nearest cell or block with words in it is the one.
      if (words && n.nodeType === 1) break;
    }
    text = squash(text.replace(/^[\s*:]+|[\s*:]+$/g, ''));
    if (text) return /\p{L}/u.test(text) && text.length <= 50 && text.split(' ').length <= 6 ? text : '';
    at = at.parentElement;
    if (!at || matches(at, ROWS)) return '';
  }
  return '';
}

/** A field in a table of rows goes by its column and its row: "Quantity, Paper". */
function columnName(el: Element): string {
  const cell = el.closest('td');
  const row = cell?.closest('tr');
  const head = row?.closest('table')?.querySelector('tr');
  if (!cell || !row || !head || head === row || cell.colSpan > 1) return '';
  const th = head.children[cell.cellIndex];
  if (th?.localName !== 'th' || head.children.length < 2) return '';
  const column = ownText(th);
  const first = Array.from(row.children).find((c) => c !== cell && !c.querySelector(ANY_CONTROL) && ownText(c));
  return column && first ? squash(`${column}, ${ownText(first)}`) : column;
}

/** A form's label without its colon or its star for "required". */
const tidy = (s: string): string => s.replace(/[\s*:]+$/, '') || s;

interface Naming {
  names: [string, string][];
  hints: Map<Element, ToolkitHint>;
}
interface Named { label: string; guess?: boolean }

/** The name a person would use for the control, the way a screen reader works it out, and then the way a person does. */
function labelOf(el: Element, kind: ControlKind, naming: Naming): Named {
  const given = naming.names.find(([sel]) => matches(el, sel));
  if (given) return { label: given[1] };
  const own = squash(el.getAttribute('data-openidiom-label'));
  if (own) return { label: own };
  const said = saidName(el, kind);
  if (said) return { label: kind === 'button' ? said : tidy(said) };
  const known = naming.hints.get(el)?.name;
  if (known) return { label: squash(tidy(known)) };
  if (kind !== 'button') {
    const words = columnName(el) || (kind === 'toggle' && wordsBeside(el, 'after')) || wordsBeside(el, 'before');
    if (words) return { label: words, guess: true };
  }
  const name = humanize(el.getAttribute('name') ?? '');
  return { label: name && kind !== 'button' && !isCode(name) ? name : '' };
}

/** The name the markup gives. */
function saidName(el: Element, kind: ControlKind): string {
  const labelled = byIds(el, 'aria-labelledby');
  if (labelled) return labelled;
  const aria = squash(el.getAttribute('aria-label'));
  if (aria) return aria;
  if (kind === 'button') {
    const input = el.localName === 'input';
    const text = input ? squash(el.getAttribute('alt')) || ((el as HTMLInputElement).type === 'image' ? '' : squash((el as HTMLInputElement).value)) : ownText(el);
    if (text) return text;
    const alt = squash(el.getAttribute('alt')) || squash(el.querySelector('img[alt]:not([alt=""])')?.getAttribute('alt'));
    if (alt) return alt;
    const inner = squash(el.querySelector('svg title')?.textContent) || squash(el.querySelector('[title]')?.getAttribute('title'));
    if (inner) return inner;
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
    if (kind === 'toggle' && el.localName !== 'input') {
      const text = ownText(el);
      if (text) return text;
    }
    const placeholder = squash(el.getAttribute('placeholder') ?? el.getAttribute('aria-placeholder'));
    if (placeholder) return placeholder;
  }
  return squash(el.getAttribute('title'));
}

/* ---- radio buttons: one choice for the whole group ---- */

/** The other buttons of the same choice, in order. */
function radiosWith(el: Element): Element[] {
  const name = el.getAttribute('name');
  if (el.localName === 'input' && name) {
    const form = (el as HTMLInputElement).form;
    return Array.from((form ?? el.ownerDocument).querySelectorAll('input[type=radio]')).filter((r) => r.getAttribute('name') === name && (r as HTMLInputElement).form === form);
  }
  const inner = el.querySelector('input[type=radio][name]')?.getAttribute('name');
  const all = Array.from(el.ownerDocument.querySelectorAll('[role=radio],[role=menuitemradio]'));
  if (inner) return all.filter((r) => r.querySelector('input[type=radio]')?.getAttribute('name') === inner);
  const box = el.closest('[role=radiogroup],[role=menu]') ?? el.parentElement;
  return all.filter((r) => (r.closest('[role=radiogroup],[role=menu]') ?? r.parentElement) === box);
}

const radioOn = (el: Element): boolean => (el.localName === 'input' ? (el as HTMLInputElement).checked : el.getAttribute('aria-checked') === 'true');

function radioName(el: Element, naming: Naming): string {
  const given = naming.names.find(([sel]) => matches(el, sel));
  return given?.[1] ?? (saidName(el, 'toggle') || wordsBeside(el, 'after') || wordsBeside(el, 'before'));
}

function radioGroupName(group: Element[], naming: Naming): string {
  const first = group[0]!;
  const box = first.closest('[role=radiogroup]');
  const said = box && (squash(box.getAttribute('data-openidiom-label')) || squash(box.getAttribute('aria-label')) || byIds(box, 'aria-labelledby'));
  if (said) return tidy(said);
  const set = first.closest('fieldset');
  const legend = set && set.querySelectorAll(RADIOS).length === group.length ? squash(set.querySelector('legend')?.textContent, 80) : '';
  if (legend) return legend;
  const words = wordsBeside(first, 'before');
  const options = group.map((r) => radioName(r, naming));
  if (words && !options.includes(words)) return words;
  return clip(options.filter(Boolean).join(' or '), 80);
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
  const button = el as HTMLButtonElement;
  return (el.localName === 'input' && /^(?:submit|image)$/.test(button.type)) || (el.localName === 'button' && button.type === 'submit' && button.form) ? 'submit' : undefined;
}

/** A handler that only stops the event, which does nothing for a person. `return save()` does something. */
const IDLE = /^(?:\s*(?:javascript:|event\.\w+\(\)|event\.\w+\s*=\s*\w+|return\b(?:\s*(?:false|true)\b)?|void\s*\(?\s*0\s*\)?|;))*\s*$/;

function kindOf(el: Element): ControlKind | null {
  const tag = el.localName;
  if (tag === 'select') return (el as HTMLSelectElement).multiple ? null : 'choice';
  if (matches(el, TOGGLES)) return 'toggle';
  if (tag === 'input') {
    const type = (el as HTMLInputElement).type;
    if (type === 'radio') return null;
    if (type === 'button' || type === 'submit' || type === 'image') return 'button';
    return TEXT_TYPES.has(type) ? 'field' : null;
  }
  if (matches(el, BUTTONS) || (matches(el, 'a[href]') && linkAction(el))) return 'button';
  if (matches(el, FIELDS)) return 'field';
  if (matches(el, CLICKS) && !matches(el, NOT_CLICKS) && !matches(el, 'a[href]')) {
    return IDLE.test(el.getAttribute('onclick') ?? '') ? null : 'button';
  }
  return null;
}

function fieldValue(el: Element): string {
  if (el.localName === 'select') return squash((el as HTMLSelectElement).selectedOptions[0]?.textContent, 80);
  const type = (el as HTMLInputElement).type;
  if (el.localName === 'input' && (type === 'checkbox' || type === 'radio')) return (el as HTMLInputElement).checked ? 'on' : 'off';
  if (el.localName === 'input' || el.localName === 'textarea') return squash((el as HTMLInputElement).value, 80);
  return '';
}

/** What a press would carry: the filled-in fields of the same form, never a secret one. */
function formValues(el: Element, offLimits: string[], naming: Naming): { label: string; value: string }[] {
  const form = (el as HTMLButtonElement).form ?? el.closest('form,[role=form],dialog,[role=dialog]');
  if (!form) return [];
  const out: { label: string; value: string }[] = [];
  const add = (label: string, value: string): void => {
    if (label && value) out.push({ label: clip(label, 60), value });
  };
  for (const f of Array.from(form.querySelectorAll('input,select,textarea'))) {
    if (out.length >= 8) break;
    if (f === el || matches(f, SECRET) || hit(f, ALWAYS_OFF) || offLimits.some((s) => hit(f, s)) || !visible(f)) continue;
    if ((f as HTMLInputElement).type === 'radio') {
      if ((f as HTMLInputElement).checked) add(radioGroupName(radiosWith(f), naming), radioName(f, naming));
      continue;
    }
    const hint = naming.hints.get(f);
    if ((f as HTMLInputElement).readOnly === true && !hint?.get) continue;
    const kind = hint?.kind ?? kindOf(f);
    if (!kind || kind === 'button') continue;
    const value = hint?.get?.() || fieldValue(f);
    if (kind === 'toggle' && value === 'off') continue;
    add(labelOf(f, kind, naming).label, value);
  }
  return out;
}

function onScreen(el: Element): boolean {
  const view = el.ownerDocument.defaultView;
  if (!view) return false;
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.right > 0 && r.top < view.innerHeight && r.left < view.innerWidth;
}

/** Sets a value inside a frame, whose elements belong to another window than this script. */
function writeIn(el: Element, value: string): void {
  const view = el.ownerDocument.defaultView as (Window & typeof globalThis) | null;
  if (!view) return;
  if (el.localName === 'select') {
    const want = value.trim().toLowerCase();
    const opt = Array.from((el as HTMLSelectElement).options).find((o) => squash(o.textContent).toLowerCase() === want || o.value.toLowerCase() === want);
    if (!opt) return;
    (el as HTMLSelectElement).value = opt.value;
  } else if (el.localName === 'input' || el.localName === 'textarea') {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value);
  } else {
    el.textContent = value;
  }
  for (const type of ['input', 'change']) el.dispatchEvent(new view.Event(type, { bubbles: true }));
}

/** SAP UI5 marks its widgets, and reacts to the mouse going down and up, not to a bare click. */
const DRAWN = '[data-sap-ui]';

function press(el: Element): void {
  const view = el.ownerDocument.defaultView as (Window & typeof globalThis) | null;
  if (view && hit(el, DRAWN)) {
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, view, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    for (const type of ['mousedown', 'mouseup']) el.dispatchEvent(new view.MouseEvent(type, at));
  }
  (el as HTMLElement).click();
}

/** A selector that finds only this element, by what is least likely to change. */
function selectorOf(el: Element): string {
  const root = el.ownerDocument;
  const only = (sel: string): boolean => {
    try {
      return root.querySelectorAll(sel).length === 1;
    } catch {
      return false;
    }
  };
  const quote = (s: string): string => `"${s.replace(/["\\]/g, '\\$&')}"`;
  const tag = el.localName;
  const id = el.getAttribute('id');
  // An id with a counter in it is another one on the next load.
  if (id && !/\d{3,}/.test(id) && only(`#${CSS.escape(id)}`)) return `#${CSS.escape(id)}`;
  for (const attr of ['name', 'data-testid', 'onclick', 'src', 'title']) {
    const v = el.getAttribute(attr);
    if (v && v.length <= 80 && only(`${tag}[${attr}=${quote(v)}]`)) return `${tag}[${attr}=${quote(v)}]`;
  }
  let path = '';
  for (let at: Element | null = el; at && at !== root.documentElement; at = at.parentElement) {
    const kin = Array.from(at.parentElement?.children ?? []).filter((c) => c.localName === at!.localName);
    path = `${at.localName}${kin.length > 1 ? `:nth-of-type(${kin.indexOf(at) + 1})` : ''}${path ? ` > ${path}` : ''}`;
    const up = at.parentElement?.getAttribute('id');
    if (up && !/\d{3,}/.test(up) && only(`#${CSS.escape(up)} > ${path}`)) return `#${CSS.escape(up)} > ${path}`;
    if (only(path)) return path;
  }
  return path;
}

/** What the code calls a control with no name: its picture's file, its name attribute, its icon class or its handler. */
function hintOf(el: Element): string {
  const src = (el.getAttribute('src') ?? el.querySelector('img[src]')?.getAttribute('src') ?? '').split(/[?#]/)[0]!;
  if (src && !/^data:/i.test(src)) return clip(src.split('/').pop() ?? '', 60);
  const icon = Array.from(el.querySelectorAll('[class]')).flatMap((c) => Array.from(c.classList)).find((c) => /^(?:fa|icon|glyphicon|mdi|bi)-/.test(c));
  return clip(el.getAttribute('name') || icon || squash(el.getAttribute('onclick')) || el.getAttribute('id') || '', 60);
}

/**
 * The controls on the page right now. Ids stay with their element for as long as it lives, so a
 * control keeps its id from one ask to the next.
 */
export function discoverControls(opts: DiscoverOptions): DomControl[] {
  return surveyControls(opts).controls;
}

/** The controls on the page right now, and what stands in the way of the rest. */
export function surveyControls(opts: DiscoverOptions): ControlSurvey {
  const out: { control: DomControl; guess: boolean; score: number; order: number }[] = [];
  const gaps: ControlGap[] = [];
  let frames = 0;
  let order = 0;
  const off = Array.isArray(opts.offLimits) ? opts.offLimits.filter((s) => typeof s === 'string' && s.trim()) : [];
  const safe = Array.isArray(opts.safe) ? opts.safe.filter((s) => typeof s === 'string' && s.trim()) : [];
  const max = Number.isFinite(opts.max) ? Math.max(0, Math.min(200, Math.floor(opts.max!))) : 30;
  const names = Object.entries(opts.names ?? {}).map(([sel, name]): [string, string] => [sel, squash(name)]).filter(([sel, name]) => sel.trim() && name);
  const seenLabels = new Map<string, number>();
  const untouched = (el: Element): boolean => hit(el, ALWAYS_OFF) || matches(el, SECRET) || off.some((s) => hit(el, s));

  /** The label, told apart from others like it. Two "Edit" buttons are told apart by where they are, then by their order. */
  const unique = (kind: ControlKind, label: string): string => {
    const key = `${kind}:${label.toLowerCase()}`;
    const count = (seenLabels.get(key) ?? 0) + 1;
    seenLabels.set(key, count);
    return count > 1 ? clip(`${label} (${ordinal(count)})`, 120) : label;
  };
  const idFor = (el: Element): string => {
    let id = ids.get(el);
    if (!id) {
      id = `c${nextId}`;
      nextId += 1;
      ids.set(el, id);
    }
    return id;
  };
  // When a page has more controls than fit, the page's own content beats its menus and footer,
  // an open dialog beats everything, and what is on screen beats what is not.
  const keep = (control: DomControl, el: Element, guess: boolean): void => {
    const score = (hit(el, 'dialog[open],[role=dialog],[aria-modal="true"]') ? 8 : 0) + (hit(el, CHROME) ? 0 : 4) + (onScreen(el) ? 2 : 0) + (hit(el, 'form,[role=form],main,[role=main]') ? 1 : 0);
    out.push({ control, guess, score, order });
  };
  const gap = (why: GapReason, kind: ControlGap['kind'], el: Element): void => {
    const near = groupName(el);
    const hint = hintOf(el);
    gaps.push({ why, kind, selector: selectorOf(el), el, ...(near ? { near } : {}), ...(hint ? { hint } : {}) });
  };

  function look(root: Element, frame: Element | null): void {
    const view = root.ownerDocument.defaultView;
    if (!view) return;
    const naming: Naming = { names, hints: toolkitHints(view) };
    const { hints } = naming;
    const grouped = new Set<Element>();
    const all = `a[href],${BUTTONS},${TOGGLES},${FIELDS},${RADIOS},${DROPDOWNS},${CLICKS},select`;
    const found = Array.from(root.querySelectorAll(all));
    const have = new Set(found);
    const extra = Array.from(hints.keys()).filter((el) => !have.has(el) && root.contains(el));
    if (extra.length) {
      found.push(...extra);
      found.sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1));
    }
    for (const el of found) {
      const hint = hints.get(el);
      order += 1;

      if (matches(el, RADIOS)) {
        if (grouped.has(el) || (el.localName === 'input' && el.parentElement?.closest('[role=radio]'))) continue;
        const group = radiosWith(el).filter((r) => !untouched(r) && visible(r));
        for (const r of group) grouped.add(r);
        const options = group.map((r) => radioName(r, naming));
        if (!group.length) continue;
        if (options.some((o) => !o)) {
          gap('no-name', 'choice', group[options.indexOf('')]!);
          continue;
        }
        const section = groupName(el);
        const name = radioGroupName(group, naming);
        const label = unique('choice', name);
        const about = section && section.toLowerCase() !== label.toLowerCase() ? { about: clip(`In "${section}".`, 120) } : {};
        let box: Element = group[0]!;
        while (box.parentElement && !group.every((r) => box.contains(r))) box = box.parentElement;
        keep({
          id: idFor(group[0]!), page: opts.page, kind: 'choice', label, risk: 'runs', el: group[0]!, ring: frame ?? box, options, ...about,
          get: () => options[group.findIndex(radioOn)] ?? null,
          set: (v) => {
            const at = options.findIndex((o) => o.toLowerCase() === String(v).trim().toLowerCase());
            if (at >= 0 && !radioOn(group[at]!)) press(group[at]!);
          },
        }, el, name === wordsBeside(group[0]!, 'before'));
        continue;
      }

      const kind = hint?.kind ?? kindOf(el);
      if (untouched(el) || !visible(el)) continue;
      // A widget is counted once, as the part its library names.
      let inside = el.parentElement;
      while (inside && inside !== root && !hints.get(inside)?.set) inside = inside.parentElement;
      if (inside && inside !== root) continue;
      // The real box inside a drawn one is the same switch.
      if (kind === 'toggle' && el.parentElement && hit(el.parentElement, '[role=checkbox],[role=switch]')) continue;
      if (!kind) {
        if (matches(el, DROPDOWNS) && !el.querySelector('input:not([type=hidden]),select') && !hit(el.parentElement ?? el, DROPDOWNS) && !Array.from(hints).some(([h, x]) => x.set && (el.contains(h) || h.contains(el)))) gap('dropdown', 'choice', el);
        continue;
      }
      if (((el as HTMLInputElement).readOnly === true && !hint?.set) || (el as HTMLInputElement).type === 'hidden') continue;
      // A button inside a button, or a menu item that is only a wrapper for one, is counted once.
      if (kind === 'button' && el.parentElement && hit(el.parentElement, 'button,[role=button],[role=tab]')) continue;
      // Something clickable around other controls is a layout, such as a row that opens. Its controls count.
      const loose = !matches(el, `${BUTTONS},a[href]`) && kind === 'button';
      if (loose && el.querySelector(ANY_CONTROL)) continue;
      const { label: name, guess } = labelOf(el, kind, naming);
      if (!name) {
        gap('no-name', kind, el);
        continue;
      }
      const group = groupName(el);
      const label = unique(kind, name);
      const marked = (el.getAttribute('data-openidiom-risk') ?? '').trim();
      const trusted = marked === 'runs' || safe.some((s) => matches(el, s));
      const risk: Risk = kind === 'field' || kind === 'choice' ? 'runs' : marked === 'clickOnly' ? 'clickOnly' : trusted ? 'runs' : 'asks';
      const control: DomControl = { id: idFor(el), page: opts.page, kind, label, risk, el };
      if (group && group.toLowerCase() !== label.toLowerCase()) control.about = clip(`In "${group}".`, 120);
      const drawn = hit(el, DRAWN);
      if (drawn && kind === 'button') control.run = () => press(el);
      if (frame) control.ring = frame;
      if (frame || drawn) {
        if (kind === 'toggle') {
          const on = (): boolean => (el.localName === 'input' ? (el as HTMLInputElement).checked : (el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed')) === 'true');
          control.get = on;
          control.set = (v) => {
            if (on() !== v) press(el);
          };
        } else if (frame && kind !== 'button') {
          control.get = () => (el.localName === 'select' || !('value' in el) ? fieldValue(el) || squash(el.textContent) : (el as HTMLInputElement).value);
          control.set = (v) => writeIn(el, String(v));
        }
        if (frame && el.localName === 'select') control.options = Array.from((el as HTMLSelectElement).options).map((o) => squash(o.textContent)).filter(Boolean);
      }
      if (hint?.options) control.options = hint.options;
      if (hint?.get) control.get = hint.get;
      if (hint?.set) control.set = hint.set;
      const intent = kind === 'button' || kind === 'toggle' ? intentOf(el, label) : undefined;
      if (intent) control.intent = intent;
      if (kind === 'button' || kind === 'toggle') {
        const verb = kind === 'toggle' ? 'Switch' : intent === 'export' && matches(el, 'a[href]') ? 'Download' : 'Press';
        control.describe = (): Partial<ApprovalInfo> => {
          const values = formValues(el, off, naming);
          const where = group ? `In "${group}". ` : '';
          const detail = `${where}${values.map((v) => `${v.label}: ${v.value}.`).join(' ')}`.trim();
          return {
            title: `${verb} "${clip(label, 120)}"?`,
            detail: detail || 'This control was found on the page. Nobody has marked it as safe, so it waits for you.',
            snap: JSON.stringify([label, values]),
          };
        };
      }
      keep(control, el, !!guess);
    }

    for (const el of Array.from(root.querySelectorAll('iframe,frame'))) {
      if (untouched(el) || !visible(el)) continue;
      const box = el.getBoundingClientRect();
      let inner: Document | null = null;
      try {
        inner = (el as HTMLIFrameElement).contentDocument;
      } catch {
        // Another site.
      }
      const body = inner?.body;
      if (body) {
        const before = order;
        look(body, frame ?? el);
        if (order > before) frames += 1;
      } else if (!inner && box.width >= 200 && box.height >= 100) gap('frame', 'frame', el);
    }
  }

  try {
    const root = opts.root ?? (typeof document === 'undefined' ? null : document.body);
    if (root) look(root, null);
  } catch {
    // An odd page gives what was found so far.
  }
  out.sort((a, b) => b.score - a.score || a.order - b.order);
  const kept = out.slice(0, max).sort((a, b) => a.order - b.order);
  return { controls: kept.map((x) => x.control), guessed: kept.filter((x) => x.guess).map((x) => x.control), gaps, frames };
}

function ordinal(n: number): string {
  const words = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
  return words[n] ?? `number ${n}`;
}
