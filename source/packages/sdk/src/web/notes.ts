/**
 * Notes on a custom view. The person points at a row, a block or the title, writes beside it, and sends
 * all of the notes together. Each answer comes back beside its note.
 *
 * This is only what is seen and pressed. The notes themselves belong to whoever makes this: slates.ts keeps
 * them on the view and sends them to the model, and the page behind a shared link sends them to its owner.
 */
import type { SlateNote } from '../types';
import { SLATE_CAPS } from '../slates';
import { clip } from '../text';
import { HAND, loadHand } from './hand';
import { OrbEngine } from './orb';
import { Pointer, cursorOf, elementAt } from './pointing';
import type { PointTarget } from './pointing';
import { maker } from './sheet';
import type { Spot } from './sheet';
import type { ThemeStops } from './tokens';

export interface NotesOptions {
  doc: Document;
  win: Window;
  /** The scrolling part the view is drawn in, or null when none is on screen. */
  sheet(): HTMLElement | null;
  spots: WeakMap<Element, Spot>;
  theme(): { stops: ThemeStops; accent: string };
  list(): SlateNote[];
  add(spot: Spot, text: string): void;
  edit(id: string, text: string): void;
  remove(ids: string[]): void;
  send(): void;
  /** Opens the passage an answer came from. */
  onSource?(note: SlateNote): void;
  /** Said for screen readers and shown in the bar. */
  status(text: string): void;
  /** False for a note that is not this person's to take away. */
  mayRemove?(note: SlateNote): boolean;
  /** One more thing to do on the strip once notes are answered. */
  after?(): { label: string; run(): void } | null;
  /** What each text on the strip says, where it is not the usual one. */
  words?: Partial<Words>;
}

interface Words {
  /** Before the first note. */
  empty: string;
  send(n: number, theirs: number): string;
  sending: string;
  /** Under a note that was sent and has no answer. Nothing when left out. */
  sent?: string;
}

export interface NotesLayer {
  readonly active: boolean;
  /** Point at things and write beside them, until it is done. */
  start(): void;
  stop(): void;
  /** Puts the notes on a sheet that was just drawn. */
  draw(): void;
  setSending(on: boolean): void;
  /** Said out loud while a note is open: the words go in the note. False when none is open. */
  dictate(text: string): boolean;
  setTheme(): void;
  destroy(): void;
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
/** A line with a loose hook at its end, as someone would draw it beside a row. */
const HOOK = 'M4 3c-.6 5.4 1.6 9.6 8.6 10.4M9 9.6l4 3.8-4.6 3';
const PEN = 'M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z';
const CROSS = 'M6 6l12 12M18 6 6 18';
const GO = 'M7 17 17 7M9 7h8v8';

const CARD_CSS = `
:host{all:initial!important;display:block!important;grid-column:1/-1!important;flex:1 0 100%!important;min-width:0!important;position:sticky!important;left:0!important}
*{box-sizing:border-box}
.n{display:flex;align-items:flex-start;gap:4px;max-width:560px;padding:2px 0 6px;color:var(--ink);font:400 14px/1.45 var(--font);text-align:left;white-space:normal}
.n.new{animation:in .24s cubic-bezier(.2,.8,.2,1)}
@keyframes in{from{opacity:0;transform:translateY(-4px)}}
.hook{flex:none;margin:1px 0 0;color:var(--pen)}
.body{flex:1;min-width:0}
.t{margin:0;color:var(--pen);font:600 21px/1.15 ${HAND};transform:rotate(-.5deg);transform-origin:0 50%;overflow-wrap:anywhere}
.by,.quiet{color:var(--muted);font-size:12.5px}
.by{font-weight:600}
.a{display:flex;align-items:flex-start;gap:7px;margin:5px 0 0}
.a canvas{flex:none;margin:-1px 0 0 -2px}
.a p{margin:0;padding-top:1px;overflow-wrap:anywhere}
.acts{display:flex;flex:none;margin:-3px 0 0;opacity:.5;transition:opacity .12s}
.n:hover .acts,.acts:focus-within{opacity:1}
@media (hover:none){.acts{opacity:1}}
button{appearance:none;display:inline-grid;place-items:center;min-width:28px;height:28px;margin:0;padding:0;border:0;border-radius:8px;background:none;color:var(--muted);font:inherit;cursor:pointer}
button:hover{background:color-mix(in srgb,var(--ink) 7%,transparent);color:var(--ink)}
button:focus-visible{outline:2px solid var(--ink);outline-offset:1px}
textarea:focus{border-color:var(--ink);outline:1px solid var(--ink)}
@media (pointer:coarse){button{min-width:40px;height:40px}}
textarea{display:block;width:100%;min-height:34px;max-height:140px;margin:0;padding:5px 10px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:var(--pen);font:600 21px/1.15 ${HAND};resize:none;overflow:auto}
textarea::placeholder{color:var(--muted);opacity:1}
.write{display:flex;flex:1;gap:8px;align-items:flex-end;min-width:0}
.write button{flex:none;padding:0 12px;height:36px;border-radius:10px;background:var(--ink);color:var(--card);font-weight:600}
.write button:hover{background:var(--ink);color:var(--card);opacity:.9}
@media (prefers-reduced-motion:reduce){.n.new{animation:none}}
`;

export function createNotes(o: NotesOptions): NotesLayer {
  const { doc, win } = o;
  const { el, icon } = maker(doc);
  const words: Words = {
    empty: `${win.matchMedia?.('(pointer:coarse)').matches ? 'Tap' : 'Click'} a row, a block or the title, and write beside it.`,
    send: (n, theirs) => (theirs === n ? (n === 1 ? 'Answer this note' : `Answer ${n} notes`) : n === 1 ? 'Send this note' : `Send ${n} notes`),
    sending: 'Going through your notes.',
    ...o.words,
  };
  let on = false;
  let sending = false;
  /** The note being written, and the one it changes when it is not new. */
  let writing: { spot: Spot; id?: string; card: HTMLElement; field: HTMLTextAreaElement } | null = null;
  let last: Element | null = null;
  let engines: OrbEngine[] = [];
  let known = new Set<string>();

  /* ---- what can be pointed at ---- */

  /** The nearest thing a note can be about: a row, else its block, else nothing. */
  function markAt(from: Element | null): Element | null {
    const sheet = o.sheet();
    for (let at = from; at && at !== sheet; ) {
      if (at.hasAttribute('data-openidiom-note') || at.hasAttribute('data-openidiom-ui')) return null;
      if (at.matches('section.bk') || (o.spots.has(at) && at.tagName !== 'H2')) return at;
      at = at.assignedSlot ?? at.parentElement;
    }
    return null;
  }
  const spotOf = (at: Element | null): Spot | undefined => (at ? o.spots.get(at) ?? o.spots.get(at.querySelector('h2') ?? at) : undefined);

  /** Everything on the sheet that can take a note, top to bottom. */
  function marks(): Element[] {
    const out: Element[] = [];
    const add = (e: Element): void => {
      if (o.spots.has(e) && e.tagName !== 'H2') out.push(e);
    };
    o.sheet()?.querySelectorAll('h1,section.bk,.r,slot').forEach((e) => {
      if (e.matches('section.bk')) out.push(e);
      else if (e instanceof HTMLSlotElement) for (const node of e.assignedElements()) for (const x of node.querySelectorAll('*')) add(x);
      else add(e);
    });
    return out;
  }
  const targetOf = (at: Element | null): PointTarget | null => {
    const spot = spotOf(at);
    return at && spot ? { text: spot.about, el: at } : null;
  };

  const pointer = new Pointer({
    doc,
    win,
    stops: o.theme().stops,
    within: () => o.sheet(),
    at: (x, y) => targetOf(markAt(elementAt(doc, x, y))),
    step: (from, by) => {
      const all = marks();
      const at = all.indexOf(from?.el ?? last ?? doc.body);
      const next = all[at < 0 ? (by > 0 ? 0 : all.length - 1) : Math.max(0, Math.min(all.length - 1, at + by))];
      next?.scrollIntoView({ block: 'nearest' });
      return targetOf(next ?? null);
    },
    onPick: (t) => {
      const spot = spotOf(t.el ?? null);
      if (!spot) return;
      last = t.el ?? null;
      pointer.hold(t);
      write(spot);
    },
    onCancel: () => stop(),
    onKey: (t) => o.status(t.text),
  });

  /* ---- writing one ---- */

  function shell(): { card: HTMLElement; box: HTMLElement } {
    const card = el('div');
    card.setAttribute('data-openidiom-note', '');
    card.setAttribute('data-openidiom-ui', '');
    const root = card.attachShadow({ mode: 'open' });
    const style = el('style');
    style.textContent = CARD_CSS;
    const box = el('div', 'n');
    root.append(style, box);
    // A card can stand in the app's own table, which knows none of the sheet's colours.
    const css = o.sheet() ? win.getComputedStyle(o.sheet()!) : null;
    for (const name of ['ink', 'muted', 'line', 'card', 'font']) card.style.setProperty(`--${name}`, css?.getPropertyValue(`--${name}`) ?? '');
    card.style.setProperty('--pen', o.theme().accent);
    return { card, box };
  }

  function small(label: string, face: string, run: () => void): HTMLButtonElement {
    const b = el('button');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(icon(face, 16));
    b.addEventListener('click', run);
    return b;
  }

  function write(spot: Spot, note?: SlateNote): void {
    const { card, box } = shell();
    const field = el('textarea');
    field.rows = 1;
    field.maxLength = SLATE_CAPS.note;
    field.value = note?.text ?? '';
    field.placeholder = 'What about this?';
    field.setAttribute('aria-label', `Note on ${spot.about || 'this view'}`);
    const done = el('button', '', note ? 'Change' : 'Add');
    done.type = 'button';
    const finish = (): void => {
      const text = clip(field.value, SLATE_CAPS.note);
      if (!text) return cancel();
      writing = null;
      known = new Set(o.list().map((n) => n.id));
      if (note) o.edit(note.id, text);
      else o.add(spot, text);
      if (on) pointer.pick();
      else o.sheet()?.querySelector<HTMLElement>('.tray .main')?.focus({ preventScroll: true });
    };
    const cancel = (): void => {
      writing = null;
      draw();
      if (on) pointer.pick();
    };
    done.addEventListener('click', finish);
    field.addEventListener('input', () => {
      field.style.height = 'auto';
      field.style.height = `${field.scrollHeight + 2}px`;
    });
    // Nothing typed here is a shortcut of the app's, or closes the view.
    card.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === 'Escape') cancel();
      else if (e.key === 'Enter' && !e.shiftKey && e.composedPath()[0] === field) {
        e.preventDefault();
        finish();
      }
    });
    for (const type of ['keyup', 'keypress'] as const) card.addEventListener(type, (e) => e.stopPropagation());
    box.append(icon(HOOK, 20), el('div', 'write', field, done));
    box.firstElementChild!.setAttribute('class', 'hook');
    writing = { spot, id: note?.id, card, field };
    draw();
    field.focus({ preventScroll: true });
    card.scrollIntoView({ block: 'nearest' });
  }

  /* ---- drawing them ---- */

  function cardOf(note: SlateNote, orphan: boolean): HTMLElement {
    const { card, box } = shell();
    if (!known.has(note.id)) box.classList.add('new');
    const hook = icon(HOOK, 20);
    hook.setAttribute('class', 'hook');
    const body = el('div', 'body');
    if (note.by) body.append(el('div', 'by', note.by));
    if (orphan && note.about) body.append(el('div', 'quiet', `On ${note.about}`));
    body.append(el('p', 't', note.text));
    if (note.reply) {
      const face = el('canvas');
      const answer = el('div', 'a', face, el('p', '', note.reply.text));
      if (note.reply.chunk && o.onSource) answer.append(small('Show where this answer comes from', GO, () => o.onSource!(note)));
      engines.push(new OrbEngine(face, { size: 22, colors: o.theme().stops }));
      body.append(answer);
    } else if (note.state === 'sent' && words.sent) body.append(el('div', 'quiet', words.sent));
    const acts = el('div', 'acts');
    const mine = !note.by;
    if (mine && note.state === 'draft') acts.append(small('Change this note', PEN, () => write({ block: note.block, row: note.row, about: note.about }, note)));
    if (note.state !== 'sent' && (o.mayRemove?.(note) ?? true)) acts.append(small('Remove this note', CROSS, () => o.remove([note.id])));
    box.append(hook, body, acts);
    return card;
  }

  /** Puts a card under what it is about, in whatever that is built of. */
  function place(card: HTMLElement, mark: Element, after: Map<Element, Element>): void {
    if (mark instanceof HTMLTableRowElement) {
      let line = after.get(mark) as HTMLTableRowElement | undefined;
      if (!line) {
        line = doc.createElement('tr');
        line.setAttribute('data-openidiom-note', '');
        const cell = doc.createElement('td');
        cell.colSpan = Math.max(1, [...mark.cells].reduce((n, c) => n + c.colSpan, 0));
        cell.style.cssText = 'padding-top:0;text-align:left;white-space:normal';
        // A table wider than its box scrolls sideways, and the words stay in sight.
        const box = mark.closest('table')!.parentElement!;
        if (box.clientWidth) card.style.maxWidth = `${box.clientWidth}px`;
        line.append(cell);
        mark.after(line);
        for (const c of mark.cells) c.style.borderBottomColor = 'transparent';
        after.set(mark, line);
      }
      if (line.firstElementChild!.firstElementChild) card.style.maxWidth = (line.firstElementChild!.firstElementChild as HTMLElement).style.maxWidth;
      line.firstElementChild!.append(card);
      return;
    }
    if (mark.matches('section.bk')) {
      const at = after.get(mark) ?? mark.querySelector('.bh')!;
      at.after(card);
      after.set(mark, card);
    } else if (mark.tagName === 'H1') {
      const at = after.get(mark) ?? mark.closest('header')!;
      at.after(card);
      after.set(mark, card);
    } else if (narrow(mark)) {
      const strip = mark.parentElement!;
      const at = after.get(strip) ?? strip;
      at.after(card);
      after.set(strip, card);
    } else mark.append(card);
  }
  /** Things laid side to side have no room for a sentence, so the notes on them go under the lot. */
  const narrow = (mark: Element): boolean => mark.matches('li,article,.tiles>*') && mark.getBoundingClientRect().width < 300;

  function draw(): void {
    for (const e of engines) e.destroy();
    engines = [];
    const sheet = o.sheet();
    if (!sheet) return;
    const typed = writing && { start: writing.field.selectionStart, end: writing.field.selectionEnd, had: isIn(writing.field) };
    for (const old of sheet.querySelectorAll('[data-openidiom-note],.tray')) old.remove();
    const all = marks();
    for (const m of all) {
      m.classList.remove('noted');
      if (m instanceof HTMLTableRowElement) for (const old of m.parentElement?.querySelectorAll(':scope>[data-openidiom-note]') ?? []) old.remove();
      if (m instanceof HTMLTableRowElement) for (const c of m.cells) c.style.removeProperty('border-bottom-color');
    }
    const after = new Map<Element, Element>();
    const find = (block: string, row?: string): Element | undefined =>
      all.find((m) => {
        const s = spotOf(m)!;
        return s && s.block === block && s.row === row;
      });
    const put = (card: HTMLElement, spot: { block: string; row?: string }): boolean => {
      const mark = find(spot.block, spot.row);
      const to = mark ?? find(spot.block) ?? find('');
      if (!to) return false;
      if (spot.row && mark) mark.classList.add('noted');
      place(card, to, after);
      return !!mark;
    };
    for (const note of o.list()) {
      if (writing?.id === note.id) {
        put(writing.card, note);
        continue;
      }
      const mark = find(note.block, note.row);
      put(cardOf(note, !mark || narrow(mark)), note);
    }
    if (writing && !writing.id) put(writing.card, writing.spot);
    if (writing && typed?.had) {
      writing.field.focus({ preventScroll: true });
      writing.field.setSelectionRange(typed.start, typed.end);
    }
    drawTray(sheet);
    sheet.classList.toggle('noting', on);
    known = new Set(o.list().map((n) => n.id));
  }
  const isIn = (field: HTMLElement): boolean => (field.getRootNode() as ShadowRoot).activeElement === field;

  /** One strip that stays in sight: how many notes there are, and what to do with them. */
  function drawTray(sheet: HTMLElement): void {
    const notes = o.list();
    const ready = notes.filter((n) => n.state === 'draft').length;
    const answered = notes.filter((n) => n.state === 'answered');
    if (!on && !ready && !sending && !answered.length) return;
    const tray = el('div', 'tray');
    tray.setAttribute('data-openidiom-ui', '');
    tray.setAttribute('role', 'group');
    tray.setAttribute('aria-label', 'Notes');
    const press = (label: string, cls: string, run: () => void): HTMLButtonElement => {
      const b = el('button', cls, label);
      b.type = 'button';
      // Enter on it presses it, also while the arrow keys choose a row.
      b.setAttribute('data-openidiom-cancel', '');
      b.addEventListener('click', run);
      return b;
    };
    const face = el('canvas');
    const engine = new OrbEngine(face, { size: 28, colors: o.theme().stops });
    engine.setState(sending ? 'thinking' : 'idle');
    engines.push(engine);
    const line = sending ? words.sending : ready ? readyLine(notes.filter((n) => n.state === 'draft')) : on ? words.empty : `${plural(answered.length, 'note')} answered.`;
    const text = el('span', 'say', line);
    text.setAttribute('role', 'status');
    tray.append(face, text);
    if (!sending) {
      const mine = answered.filter((n) => o.mayRemove?.(n) ?? true);
      if (mine.length && !ready) tray.append(press(mine.length === 1 ? 'Clear it' : 'Clear them', 'b', () => o.remove(mine.map((n) => n.id))));
      const more = !on && !ready ? o.after?.() : null;
      if (more) tray.append(press(more.label, 'b main', more.run));
      if (on) tray.append(press('Done', 'b', stop));
      else if (ready) tray.append(press('Add another', 'b', start));
      if (ready) {
        tray.append(press(words.send(ready, notes.filter((n) => n.state === 'draft' && n.by).length), 'b main', () => {
          stop();
          o.send();
        }));
      }
    }
    sheet.querySelector('header')?.after(tray);
  }

  /** "2 notes, not sent yet." or, when others wrote them, "Maya left 2 notes." */
  function readyLine(ready: SlateNote[]): string {
    const theirs = ready.filter((n) => n.by);
    const who = [...new Set(theirs.map((n) => n.by!))];
    const names = who.length > 2 ? `${who.length} people` : who.join(' and ');
    if (!theirs.length) return `${plural(ready.length, 'note')}, not sent yet.`;
    return theirs.length === ready.length ? `${names} left ${plural(ready.length, 'note')}.` : `${plural(ready.length, 'note')}, ${theirs.length} from ${names}.`;
  }

  function start(): void {
    if (on || !o.sheet()) return;
    on = true;
    loadHand(doc);
    pointer.setColors(o.theme().stops);
    o.sheet()!.style.setProperty('--cursor', cursorOf(o.theme().stops));
    draw();
    pointer.pick();
  }

  function stop(): void {
    pointer.clear();
    if (!on && !writing) return;
    on = false;
    // Words already typed are kept: the person pressed Done or Send, not Cancel.
    const w = writing;
    writing = null;
    const text = w ? clip(w.field.value, SLATE_CAPS.note) : '';
    if (w && text && w.id) o.edit(w.id, text);
    else if (w && text) o.add(w.spot, text);
    else draw();
  }

  return {
    get active() {
      return on;
    },
    start,
    stop,
    draw() {
      if (o.list().length) loadHand(doc);
      draw();
    },
    setSending(now) {
      sending = now;
      draw();
    },
    dictate(text) {
      if (!writing) return false;
      const { field } = writing;
      field.value = clip(`${field.value} ${text}`, SLATE_CAPS.note);
      field.dispatchEvent(new Event('input'));
      field.focus({ preventScroll: true });
      return true;
    },
    setTheme() {
      pointer.setColors(o.theme().stops);
      draw();
    },
    destroy() {
      on = false;
      writing = null;
      for (const e of engines) e.destroy();
      engines = [];
      pointer.destroy();
    },
  };
}
