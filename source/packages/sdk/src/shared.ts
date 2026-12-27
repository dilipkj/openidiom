/**
 * A copy of a custom view that can leave the app: what goes in it, and the lock on it.
 *
 * A copy holds only what was on screen. Hidden columns, rows the policy keeps from this person, the
 * passages behind the rows and everything else in the app stay where they are. It is locked in the page
 * with a key that stands after the # in the link, which a browser never sends to a server.
 *
 * Pure apart from Web Crypto: no DOM, no storage. The browser part is web/share.ts, the page a link opens
 * is apps/view, and the server part is packages/server/src/shares.ts.
 */
import type { Slate, SlateNote } from './types';
import { SLATE_KINDS } from './types';
import { SLATE_CAPS, pagesOf, reviveNote, viewBlock } from './slates';
import type { ColumnType, SlateBlockView, SlateViewRow } from './slates';
import { clip } from './text';

/** One view as the person with the link gets it. */
export interface SharedView {
  v: 1;
  title: string;
  /** What the app is called. */
  app?: string;
  /** ISO time its values were read in the app. */
  checked: string;
  /** The app's names of the pages its rows are from, by id. */
  pages: Record<string, string>;
  /** The app's look, as the custom properties the sheet is drawn with. */
  look: Record<string, string>;
  blocks: SlateBlockView[];
  /** What people with the link wrote and was answered. */
  notes: SlateNote[];
}

/** A note on its way back from someone with the link. */
export interface GuestNote { id: string; block: string; row?: string; about: string; text: string; by: string }

export const SHARED_NAME = 40;

/* ------------------------------------------------------------------ */
/* What goes in a copy                                                 */
/* ------------------------------------------------------------------ */

const STATES = ['gone', 'check', 'old'];

export function packView(slate: Slate, more: { app?: string; pageName(id: string): string; look: Record<string, string> }): SharedView {
  const seen = (rows: SlateViewRow[]): SlateViewRow[] =>
    // The id of a passage means nothing outside the app, and could say something about it.
    rows.filter((r) => r.state !== 'hidden').map((r) => ({ ...r, chunk: '' }));
  const blocks = slate.blocks.map(viewBlock).map((b) => {
    const groups = b.groups.map((g) => ({ name: g.name, rows: seen(g.rows) })).filter((g) => g.rows.length);
    return { ...b, groups, rows: groups.flatMap((g) => g.rows) };
  }).filter((b) => b.rows.length);
  const pages = [...new Set(blocks.flatMap((b) => b.rows.flatMap(pagesOf)))];
  return {
    v: 1,
    title: slate.title,
    ...(more.app ? { app: clip(more.app, 60) } : {}),
    checked: slate.checked,
    pages: Object.fromEntries(pages.map((id) => [id, clip(more.pageName(id), 80)])),
    look: cleanLook(more.look),
    blocks,
    notes: (slate.notes ?? []).filter((n) => n.by && n.reply).map((n) => ({
      id: n.from ?? n.id, block: n.block, ...(n.row ? { row: n.row } : {}), about: n.about, text: n.text, at: n.at, by: n.by, state: 'answered' as const, reply: { text: n.reply!.text },
    })),
  };
}

/** Emails and phone numbers in a copy, so the person can be told before they hand it on. */
export function personalIn(view: SharedView): { emails: number; phones: number } {
  const text = view.blocks.flatMap((b) => b.rows.flatMap((r) => r.cells.map((c) => c.text))).join('\n');
  return {
    emails: new Set(text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) ?? []).size,
    phones: new Set(text.match(/(?:\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b|\+\d{8,15}\b/g) ?? []).size,
  };
}

/** Style values are written into a page as they are, so one that could fetch something or reach past itself is dropped. */
function cleanLook(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof raw !== 'object' || raw === null) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (/^[a-z][a-z-]{0,20}$/.test(k) && typeof v === 'string' && v.length <= 300 && !/[;{}<>\\@]|url\s*\(|image|expression/i.test(v)) out[k] = v;
  }
  return out;
}

/** A copy that was unlocked, checked part by part before it is drawn. Null when it is not one. */
export function readView(raw: unknown): SharedView | null {
  const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
  const text = (v: unknown, max: number): string => (typeof v === 'string' ? clip(v, max) : '');
  const r = rec(raw);
  if (r.v !== 1) return null;
  const blocks = arr(r.blocks, SLATE_CAPS.blocks).map(rec).flatMap((b): SlateBlockView[] => {
    const id = text(b.id, 20);
    const kind = SLATE_KINDS.find((k) => k === b.kind);
    const columns = arr(b.columns, SLATE_CAPS.columns).map(rec).map((c) => ({ name: text(c.name, 80), type: (c.type === 'date' || c.type === 'amount' ? c.type : 'text') as ColumnType }));
    if (!id || !kind || !columns.length) return [];
    const row = (value: unknown): SlateViewRow => {
      const x = rec(value);
      return {
        key: text(x.key, 60),
        chunk: '',
        page: text(x.page, 80),
        ...(arr(x.also, 5).length ? { also: arr(x.also, 5).map((p) => text(p, 80)).filter(Boolean) } : {}),
        ...(STATES.includes(x.state as string) ? { state: x.state as SlateViewRow['state'] } : {}),
        cells: columns.map((_, i) => {
          const c = rec(arr(x.cells, SLATE_CAPS.columns)[i]);
          return { text: text(c.text, SLATE_CAPS.cell), ...(text(c.was, SLATE_CAPS.cell) ? { was: text(c.was, SLATE_CAPS.cell) } : {}) };
        }),
      };
    };
    const groups = arr(b.groups, SLATE_CAPS.rows).map(rec).map((g) => ({ name: text(g.name, SLATE_CAPS.cell), rows: arr(g.rows, SLATE_CAPS.rows).map(row) }));
    const total = rec(b.total);
    const roles = rec(b.roles);
    const role = (v: unknown): number => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < columns.length ? (v as number) : -1);
    return [{
      id, kind, title: text(b.title, SLATE_CAPS.title), columns, groups, rows: groups.flatMap((g) => g.rows),
      ...(text(total.text, 60) ? { total: { column: text(total.column, 80), text: text(total.text, 60) } } : {}),
      across: b.across === true, half: b.half === true,
      roles: { when: role(roles.when), title: role(roles.title), value: role(roles.value) },
    }];
  });
  if (!blocks.length) return null;
  return {
    v: 1,
    title: text(r.title, SLATE_CAPS.title) || 'Shared view',
    ...(text(r.app, 60) ? { app: text(r.app, 60) } : {}),
    checked: text(r.checked, 40),
    pages: Object.fromEntries(Object.entries(rec(r.pages)).slice(0, 60).map(([k, v]) => [k, text(v, 80)])),
    look: cleanLook(r.look),
    blocks,
    notes: arr(r.notes, SLATE_CAPS.notes).map(reviveNote).filter((n): n is SlateNote => !!n),
  };
}

/** A note from a link as it is kept on the view. Its words are a guest's: they are shown, and only sent to the model when the person sends them. */
export function readGuestNote(raw: unknown, slate: Slate, at: string): SlateNote | null {
  const n = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const from = clip(n.id, 40);
  const block = slate.blocks.find((b) => b.id === n.block);
  const note = reviveNote({ id: `g${from}`, block: block ? block.id : '', row: block ? n.row : undefined, about: n.about, text: n.text, at, by: clip(n.by, SHARED_NAME) || 'Someone', from });
  return from ? note : null;
}

/* ------------------------------------------------------------------ */
/* The lock                                                            */
/* ------------------------------------------------------------------ */

const base64url = (bytes: Uint8Array): string => {
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unbase64url = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const utf8 = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>;

/** 32 random bytes, as they stand in a link. */
export const newSecret = (): string => base64url(crypto.getRandomValues(new Uint8Array(32)));
export const isSecret = (text: unknown): text is string => typeof text === 'string' && /^[A-Za-z0-9_-]{43}$/.test(text);
/** What the server keeps instead of a word it must recognise. */
export const hashOf = async (text: string): Promise<string> => base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(text))));

export interface ViewLock {
  /** Sent to the server to show that the caller holds the link. The key cannot be worked out from it. */
  pass: string;
  seal(what: 'view' | 'note', value: unknown): Promise<string>;
  /** Null when it was not locked with this key, was changed on the way, or is the other kind of thing. */
  open(what: 'view' | 'note', locked: string): Promise<unknown>;
}

/** The key and the pass, both made from the secret in the link. */
export async function lockOf(secret: string): Promise<ViewLock> {
  const base = await crypto.subtle.importKey('raw', unbase64url(secret), 'HKDF', false, ['deriveBits', 'deriveKey']);
  const from = (info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: utf8('openidiom-view'), info: utf8(info) });
  const key = await crypto.subtle.deriveKey(from('key'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const pass = base64url(new Uint8Array(await crypto.subtle.deriveBits(from('pass'), base, 256)));
  const how = (iv: Uint8Array<ArrayBuffer>, what: string) => ({ name: 'AES-GCM', iv, additionalData: utf8(`openidiom-view:1:${what}`) });
  return {
    pass,
    async seal(what, value) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const locked = new Uint8Array(await crypto.subtle.encrypt(how(iv, what), key, utf8(JSON.stringify(value))));
      const all = new Uint8Array(12 + locked.length);
      all.set(iv);
      all.set(locked, 12);
      return base64url(all);
    },
    async open(what, locked) {
      try {
        const all = unbase64url(locked);
        const plain = await crypto.subtle.decrypt(how(all.slice(0, 12), what), key, all.slice(12));
        return JSON.parse(new TextDecoder().decode(plain)) as unknown;
      } catch {
        return null;
      }
    },
  };
}
