/**
 * The page a shared link opens. It takes the key from the part of the link after the #, asks the server
 * for the locked copy, unlocks it here and draws it the way the app did. A guest can write notes, which
 * are locked with the same key before they are sent.
 *
 * It loads nothing from anywhere and calls only the server it came from.
 */
import type { SlateNote } from '../../../packages/sdk/src/types';
import { SHARED_NAME, isSecret, lockOf, readView } from '../../../packages/sdk/src/shared';
import type { GuestNote, SharedView, ViewLock } from '../../../packages/sdk/src/shared';
import { SLATE_CAPS, reviveNote } from '../../../packages/sdk/src/slates';
import { clip } from '../../../packages/sdk/src/text';
import { createNotes } from '../../../packages/sdk/src/web/notes';
import { SHEET_CSS, createDrawer, maker } from '../../../packages/sdk/src/web/sheet';
import { themeStops } from '../../../packages/sdk/src/web/tokens';

const doc = document;
const main = doc.getElementById('view')!;
const { el, button } = maker(doc);
const id = location.pathname.split('/').filter(Boolean).pop() ?? '';
const api = new URL(`../v1/shares/${encodeURIComponent(id)}`, location.href.replace(/\/*(#.*)?$/, '')).href;

function say(text: string): void {
  main.replaceChildren(el('p', 'say', text));
}

/** What this browser wrote on this view, so opening the link again shows it. */
const kept = {
  key: `openidiom-view:${id}`,
  load(): { name: string; notes: SlateNote[] } {
    try {
      const raw = JSON.parse(localStorage.getItem(this.key) ?? '{}') as { name?: unknown; notes?: unknown[] };
      const notes = (Array.isArray(raw.notes) ? raw.notes : []).flatMap((n) => {
        const note = reviveNote(n);
        return note ? [{ ...note, state: (n as SlateNote).state === 'sent' ? ('sent' as const) : note.state }] : [];
      });
      return { name: clip(raw.name, SHARED_NAME), notes };
    } catch {
      return { name: '', notes: [] };
    }
  },
  save(name: string, notes: SlateNote[]): void {
    try {
      localStorage.setItem(this.key, JSON.stringify({ name, notes }));
    } catch {
      // A private window may refuse. The notes are still sent.
    }
  },
};

function draw(view: SharedView, lock: ViewLock, until: string): void {
  let { name, notes: mine } = kept.load();
  const answered = new Map(view.notes.map((n) => [n.id, n]));
  // An answer to something written here belongs beside it, and what others wrote stands under their name.
  mine = mine.map((n) => (answered.has(n.id) ? { ...n, state: 'answered', reply: answered.get(n.id)!.reply } : n));
  const others = view.notes.filter((n) => !mine.some((m) => m.id === n.id));
  let asking = false;
  let trouble = '';

  const host = el('div');
  host.style.cssText = 'display:block;height:100%';
  const root = host.attachShadow({ mode: 'open' });
  const style = el('style');
  style.textContent = `${SHEET_CSS}\nheader>div:first-child{flex:1 1 260px}`;
  const sheet = el('div', 's');
  sheet.setAttribute('role', 'region');
  sheet.setAttribute('aria-label', view.title);
  for (const [k, v] of Object.entries(view.look)) sheet.style.setProperty(`--${k}`, v);
  root.append(style, sheet);
  main.replaceChildren(host);
  doc.title = view.title;

  const status = el('p');
  status.setAttribute('role', 'status');
  status.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)';
  main.append(status);

  const pageName = (page: string): string => view.pages[page] ?? page;
  const drawer = createDrawer({ doc, pageName });
  const theme = { stops: themeStops(''), accent: view.look.pen ?? '#B3295E' };
  const layer = createNotes({
    doc,
    win: window,
    sheet: () => sheet,
    spots: drawer.spots,
    theme: () => theme,
    list: () => [...others, ...mine],
    add(spot, text) {
      if (mine.length >= SLATE_CAPS.notes) return void (status.textContent = 'That is as many notes as one view can hold.');
      const n = Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(36)).join('');
      change([...mine, { id: n, block: spot.block, ...(spot.row ? { row: spot.row } : {}), about: clip(spot.about, 200), text, at: new Date().toISOString(), state: 'draft' }]);
    },
    edit: (note, text) => change(mine.map((n) => (n.id === note ? { ...n, text } : n))),
    remove: (ids) => change(mine.filter((n) => !ids.includes(n.id))),
    send: () => void send(),
    status: (text) => void (status.textContent = text),
    mayRemove: (n) => !n.by,
    words: { sending: 'Sending.', sent: 'Sent' },
  });

  function change(next: SlateNote[]): void {
    mine = next;
    kept.save(name, mine);
    layer.draw();
  }

  /** Asked once, when there is something to send. */
  function nameBox(): HTMLElement {
    const field = el('input');
    field.type = 'text';
    field.maxLength = SHARED_NAME;
    field.value = name;
    field.autocomplete = 'given-name';
    field.placeholder = 'Your name';
    field.setAttribute('aria-label', 'Your name');
    const go = (): void => {
      name = clip(field.value, SHARED_NAME);
      if (!name) return field.focus();
      asking = false;
      void send();
    };
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) go();
      if (e.key === 'Escape') cancel();
    });
    const cancel = (): void => {
      asking = false;
      sheetDraw();
    };
    const box = el(
      'div', 'share',
      el('p', 'lead', 'Who are the notes from?'),
      el('p', '', 'They go to the person who shared this view. If they answer, everyone with the link can read the note and the answer here.'),
      el('div', 'line', field, button('Send', 'b main', go), button('Cancel', 'b', cancel)),
    );
    box.setAttribute('data-openidiom-ui', '');
    return box;
  }

  async function send(): Promise<void> {
    const ready = mine.filter((n) => n.state === 'draft');
    if (!ready.length) return;
    trouble = '';
    if (!name) {
      asking = true;
      sheetDraw();
      sheet.querySelector<HTMLInputElement>('.share input')?.focus();
      return;
    }
    sheetDraw();
    layer.setSending(true);
    for (const note of ready) {
      const body: GuestNote = { id: note.id, block: note.block, ...(note.row ? { row: note.row } : {}), about: note.about, text: note.text, by: name };
      const res = await fetch(`${api}/notes`, {
        method: 'POST', cache: 'no-store', credentials: 'omit',
        headers: { authorization: `Bearer ${lock.pass}`, 'content-type': 'application/json' },
        body: JSON.stringify({ body: await lock.seal('note', body) }),
      }).catch(() => null);
      if (!res?.ok) {
        trouble = res?.status === 404 ? 'This link was turned off or has ended, so the notes could not be sent.' : res?.status === 429 ? 'This view cannot take more notes.' : 'The notes could not be sent. Try again.';
        break;
      }
      mine = mine.map((n) => (n.id === note.id ? { ...n, state: 'sent' } : n));
      kept.save(name, mine);
    }
    layer.setSending(false);
    if (trouble) sheetDraw();
    status.textContent = trouble || 'Your notes are sent.';
  }

  let first = true;
  function sheetDraw(): void {
    const top = sheet.scrollTop;
    const title = el('h1', '', view.title);
    drawer.spots.set(title, { block: '', about: view.title });
    const when = new Date(view.checked);
    const read = Number.isNaN(when.getTime()) ? '' : ` As it was on ${when.toLocaleString([], { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.`;
    const ends = new Date(until).toLocaleDateString([], { month: 'long', day: 'numeric' });
    const about = el('p', 'meta', `Shared with you from ${view.app ?? 'an app'}.${read} The link works until ${ends}.`);
    const acts = el('div', 'acts', button('Add a note', 'b main', () => layer.start()));
    acts.setAttribute('data-openidiom-ui', '');
    const grid = el('div', 'grid');
    view.blocks.forEach((b, i) => grid.append(drawer.drawBlock(b, i, first)));
    first = false;
    const alert = trouble ? el('p', 'note', trouble) : null;
    alert?.setAttribute('role', 'alert');
    sheet.replaceChildren(el('div', 'in', el('header', '', el('div', '', title, about), acts), alert, asking ? nameBox() : null, grid));
    layer.draw();
    sheet.scrollTop = asking ? 0 : top;
  }
  sheetDraw();
}

async function open(): Promise<void> {
  const secret = location.hash.slice(1);
  if (!isSecret(secret)) return say('This link is not whole. Ask the person who sent it to copy it again.');
  if (!crypto.subtle) return say('This page can only unlock the view over a secure connection.');
  const lock = await lockOf(secret);
  const res = await fetch(api, { cache: 'no-store', credentials: 'omit', headers: { authorization: `Bearer ${lock.pass}` } }).catch(() => null);
  if (!res) return say('The view could not be reached. Check your connection and open the link again.');
  if (res.status === 404) return say('There is no view here any more. The link may have been turned off or have ended. Ask the person who sent it for a new one.');
  if (!res.ok) return say('The view could not be opened. Try again in a while.');
  const { body, until } = (await res.json()) as { body: string; until: string };
  const view = readView(await lock.open('view', body));
  if (!view) return say('This link does not unlock the view. Ask the person who sent it to copy it again.');
  draw(view, lock, until);
}

addEventListener('hashchange', () => void open());
void open();
