/**
 * Sharing a custom view by link, on the side of the person who shares it: makes the link, renews the copy,
 * turns it off and fetches the notes people left. What goes in a copy and how it is locked is in
 * ../shared.ts, and the server's part in packages/server/src/shares.ts.
 *
 * The link and the word that controls it stay in this browser's storage. They are never given to the
 * app's own store of views, because whoever has them can read the copy or turn it off.
 */
import type { Slate, SlateNote } from '../types';
import { SLATE_CAPS } from '../slates';
import { hashOf, isSecret, lockOf, newSecret, packView, personalIn, readGuestNote } from '../shared';
import type { SharedView } from '../shared';
import { tokenFor } from '../providers/proxy';
import { maker } from './sheet';

export interface ShareConfig {
  /** Base address of an Open Idiom server with sharing on, such as "/openidiom" or "https://openidiom.example.com". */
  endpoint: string;
  /** Sent when a link is made, when the server asks who is calling. A server with the free allowance needs none. */
  token?: string | (() => string | null | undefined | Promise<string | null | undefined>);
}

/** A link that works now. */
export interface SharedLink {
  url: string;
  /** ISO time it stops working. */
  until: string;
}

interface Kept { id: string; secret: string; owner: string; until: string; seen: number; print: string }

export interface SharingParts {
  win: Window;
  key: string;
  config: ShareConfig;
  storage: { get(key: string): string | null; set(key: string, value: string): void };
  pack(slate: Slate): SharedView;
}

export interface Sharing {
  /** How long a link may work, in days, or null while the server has not said that it shares. */
  readonly days: number[] | null;
  /** Asks the server once whether it shares. */
  ready(): Promise<boolean>;
  of(slate: string): SharedLink | null;
  /** Ids of the views that have a link that works. */
  live(): string[];
  /** True when the view is not what the link shows any more. */
  behind(slate: Slate): boolean;
  make(slate: Slate, days: number): Promise<SharedLink>;
  update(slate: Slate): Promise<SharedLink>;
  /** False when the server could not be reached, and the link may still work. */
  stop(slate: string): Promise<boolean>;
  /** Notes that came in since the last time, at most `room` of them. */
  fetch(slate: Slate, room: number): Promise<SlateNote[]>;
}

export class ShareError extends Error {}
const ENDED = 'That link no longer works. You can make a new one.';

/** A page inside another page (about:srcdoc) has no address to work from. Links are then not offered; the rest still runs. */
function homeOf(endpoint: string, win: Window): string {
  for (const from of [win.location.href, win.document.baseURI]) {
    try {
      return new URL(endpoint, from).href.replace(/\/+$/, '');
    } catch {
      // Not an address other addresses can hang on.
    }
  }
  return '';
}

export function createSharing(o: SharingParts): Sharing {
  const { win } = o;
  const base = homeOf(o.config.endpoint || '.', win);
  const at = `${o.key}:shares`;
  let days: number[] | null = null;
  let asked: Promise<boolean> | null = null;
  let token: string | null = null;

  const load = (): Record<string, Kept> => {
    try {
      const all = JSON.parse(o.storage.get(at) ?? '{}') as Record<string, Kept>;
      return Object.fromEntries(Object.entries(all).filter(([, k]) => isSecret(k?.secret) && Date.parse(k.until) > Date.now()));
    } catch {
      return {};
    }
  };
  const keep = (slate: string, kept: Kept | null): void => {
    const { [slate]: _, ...rest } = load();
    o.storage.set(at, JSON.stringify(kept ? { ...rest, [slate]: kept } : rest));
  };
  const linkOf = (k: Kept): SharedLink => ({ url: `${base}/view/${k.id}#${k.secret}`, until: k.until });
  /** The view without the time it was read, which changes without anything else changing. */
  const printOf = (slate: Slate): string => {
    const text = JSON.stringify({ ...o.pack(slate), checked: '', look: {} });
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
    return `${text.length}.${h >>> 0}`;
  };

  async function call(method: string, path: string, word: string | null, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = {};
    if (word) headers.authorization = `Bearer ${word}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    try {
      return await win.fetch(`${base}/v1/shares${path}`, { method, headers, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    } catch {
      throw new ShareError('The server could not be reached. Nothing was shared.');
    }
  }
  async function said(res: Response): Promise<Record<string, unknown>> {
    const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && raw) return raw;
    throw new ShareError(res.status === 413 ? 'This view is too big to share.' : typeof raw?.message === 'string' ? raw.message.slice(0, 200) : 'The server did not take it.');
  }

  async function create(body: unknown): Promise<Response> {
    const given = o.config.token;
    const own = typeof given === 'function' ? await given() : given;
    const res = await call('POST', '', own ?? token, body);
    if (res.status !== 401 || own) return res;
    // A server that gives everyone a small allowance wants to know one install from the next.
    const mine = `${o.key}:share-install`;
    if (!o.storage.get(mine)) o.storage.set(mine, newSecret());
    const got = await tokenFor(base, o.storage.get(mine)!).catch(() => null);
    if (!got || got === 'aborted') return res;
    token = got;
    return call('POST', '', token, body);
  }

  return {
    get days() {
      return days;
    },
    ready() {
      // The lock needs Web Crypto, which a page only has on https or on this computer.
      if (!win.isSecureContext || !win.crypto?.subtle) return Promise.resolve(false);
      return (asked ??= call('GET', '', null)
        .then(async (res) => {
          const raw = res.ok ? ((await res.json()) as { on?: unknown; days?: unknown }) : {};
          const list = Array.isArray(raw.days) ? raw.days.filter((d): d is number => typeof d === 'number' && d > 0) : [];
          if (raw.on === true && list.length) days = list;
          return days !== null;
        })
        .catch(() => false));
    },
    of(slate) {
      const kept = load()[slate];
      return kept ? linkOf(kept) : null;
    },
    live: () => Object.keys(load()),
    behind(slate) {
      const kept = load()[slate.id];
      return !!kept && kept.print !== printOf(slate);
    },
    async make(slate, forDays) {
      const secret = newSecret();
      const owner = newSecret();
      const lock = await lockOf(secret);
      const raw = await said(await create({ pass: await hashOf(lock.pass), owner: await hashOf(owner), body: await lock.seal('view', o.pack(slate)), days: forDays }));
      const kept: Kept = { id: String(raw.id), secret, owner, until: String(raw.until), seen: 0, print: printOf(slate) };
      keep(slate.id, kept);
      return linkOf(kept);
    },
    async update(slate) {
      const kept = load()[slate.id];
      if (!kept) throw new ShareError(ENDED);
      const lock = await lockOf(kept.secret);
      const res = await call('PUT', `/${kept.id}`, kept.owner, { body: await lock.seal('view', o.pack(slate)) });
      if (res.status === 404) {
        keep(slate.id, null);
        throw new ShareError(ENDED);
      }
      await said(res);
      keep(slate.id, { ...kept, seen: load()[slate.id]?.seen ?? kept.seen, print: printOf(slate) });
      return linkOf(kept);
    },
    async stop(slate) {
      const kept = load()[slate];
      if (!kept) return true;
      const res = await call('DELETE', `/${kept.id}`, kept.owner).catch(() => null);
      if (!res || (!res.ok && res.status !== 404)) return false;
      keep(slate, null);
      return true;
    },
    async fetch(slate, room) {
      const kept = load()[slate.id];
      if (!kept || room < 1) return [];
      const res = await call('GET', `/${kept.id}/notes?after=${kept.seen}`, kept.owner);
      if (res.status === 404) keep(slate.id, null);
      if (!res.ok) return [];
      const raw = (await res.json()) as { notes?: { n?: unknown; at?: unknown; body?: unknown }[] };
      const lock = await lockOf(kept.secret);
      const out: SlateNote[] = [];
      let seen = kept.seen;
      for (const item of (Array.isArray(raw.notes) ? raw.notes : []).slice(0, room)) {
        if (typeof item.n !== 'number') continue;
        seen = Math.max(seen, item.n);
        const note = typeof item.body === 'string' ? readGuestNote(await lock.open('note', item.body), slate, typeof item.at === 'string' ? item.at : '') : null;
        if (note && !slate.notes?.some((n) => n.from === note.from) && !out.some((n) => n.from === note.from)) out.push(note);
      }
      const now = load()[slate.id];
      if (now?.id === kept.id) keep(slate.id, { ...now, seen });
      return out;
    },
  };
}

export { packView };

/* ------------------------------------------------------------------ */
/* What the person sees                                                */
/* ------------------------------------------------------------------ */

export interface ShareBoxOptions {
  doc: Document;
  /** What the copy would hold now. */
  view: SharedView;
  link: SharedLink | null;
  behind: boolean;
  days: number[];
  busy: boolean;
  trouble: string;
  make(days: number): void;
  copy(url: string): void;
  update(): void;
  stop(): void;
  close(): void;
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
const listed = (names: string[]): string => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** Says what the link will show before it is made, and holds everything there is to do with it afterwards. */
export function drawShareBox(o: ShareBoxOptions): HTMLElement {
  const { el, button } = maker(o.doc);
  const { view, link } = o;
  const time = new Date(view.checked).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const rows = view.blocks.reduce((n, b) => n + b.rows.length, 0);
  const what = `${plural(view.blocks.length, 'block')} and ${plural(rows, 'row')} from ${listed(Object.values(view.pages))}, as they were at ${time}`;
  const { emails, phones } = personalIn(view);
  const personal = [emails === 1 ? '1 email address' : emails ? `${emails} email addresses` : '', phones ? plural(phones, 'phone number') : ''].filter(Boolean);
  const press = (label: string, cls: string, run: () => void): HTMLButtonElement => {
    const b = button(label, cls, run);
    b.disabled = o.busy;
    return b;
  };

  const box = el('div', 'share');
  const add = (...parts: (HTMLElement | null)[]): void => box.append(...parts.filter((x): x is HTMLElement => !!x));
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'Share this view');
  if (link) {
    const field = el('input');
    field.type = 'text';
    field.readOnly = true;
    field.value = link.url;
    field.setAttribute('aria-label', 'The link');
    field.addEventListener('focus', () => field.select());
    const day = new Date(link.until).toLocaleDateString([], { month: 'long', day: 'numeric' });
    add(
      el('p', 'lead', 'Anyone with this link can open a copy of this view.'),
      el('div', 'line', field, press('Copy link', 'b main', () => o.copy(link.url))),
      el('p', 'quiet', `It works until ${day}. Notes people leave on it show up here.`),
      o.behind ? el('p', '', 'This view has changed since. They still see the old copy.') : null,
      el('div', 'line', o.behind ? press('Update the copy', 'b', o.update) : null, press('Turn the link off', 'b', o.stop), press('Done', 'b', o.close)),
    );
  } else {
    const pick = el('select');
    pick.setAttribute('aria-label', 'How long the link works');
    for (const d of o.days) {
      const choice = el('option', '', plural(d, 'day'));
      choice.value = String(d);
      choice.selected = d === (o.days.includes(7) ? 7 : o.days[o.days.length - 1]);
      pick.append(choice);
    }
    add(
      el('p', 'lead', 'Share a copy of this view.'),
      el('p', '', `Anyone with the link sees ${what}. They can leave notes for you. They cannot open ${view.app ?? 'the app'} or change anything in it.`),
      personal.length ? el('p', 'warn', `It has ${listed(personal)} in it.`) : null,
      el('p', 'quiet', 'The copy is locked in this page before it is sent, so the server that keeps it cannot read it.'),
      el('div', 'line', el('label', '', 'The link works for ', pick), press(o.busy ? 'Making the link' : 'Make a link', 'b main', () => o.make(Number(pick.value))), press('Cancel', 'b', o.close)),
    );
  }
  if (o.trouble) {
    const line = el('p', 'warn', o.trouble);
    line.setAttribute('role', 'alert');
    box.append(line);
  }
  // Nothing typed or pressed here is the app's business, or a place to put a note.
  box.setAttribute('data-openidiom-ui', '');
  return box;
}

/** How many more notes a view can take in. */
export const roomFor = (slate: Slate): number => Math.max(0, SLATE_CAPS.notes - (slate.notes?.length ?? 0));
