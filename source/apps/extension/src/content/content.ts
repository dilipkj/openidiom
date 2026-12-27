/**
 * The Open Idiom content script: eyes and hands only. It reads the page into passages, draws highlights and
 * ink, flies the orb, and shows the pill. It holds no key, calls no model and cannot change the policy:
 * everything it does is asked of it by the service worker, and everything the person does in the pill
 * goes back to the worker as a plain message.
 *
 * Injected on demand with chrome.scripting.executeScript, so it guards against running twice and takes
 * itself out completely on dismiss.
 */
import type { Box, Finding, PageInfo, Snapshot, TrailEntry } from '../../../../packages/sdk/src/types';
import { OpenIdiomBar } from '../../../../packages/sdk/src/web/bar';
import type { OpenIdiomBarLine } from '../../../../packages/sdk/src/web/bar';
import { collectLinks, readPage, readSelection } from '../../../../packages/sdk/src/web/dom';
import { Marks } from '../../../../packages/sdk/src/web/marks';
import { OrbFlight } from '../../../../packages/sdk/src/web/orb';
import { DEFAULT_THEME, THEMES, themeStops } from '../../../../packages/sdk/src/web/tokens';
import type { ContentPrefs, FromContent, NoticeAction, ToContent } from '../shared/messages';
import { addExtras } from './extras';
import type { Extras } from './extras';
import { Notice } from './notice';
import { runScroll } from './scroll';

type PageReading = ReturnType<typeof readPage>;

interface Running {
  reopen(focus: boolean): void;
}

const GUARD = '__openidiomExtension';
const g = globalThis as typeof globalThis & { [GUARD]?: Running };

/** How long after a real click or key press a pill event still counts as the person's own. */
const TRUSTED_MS = 1600;

function start(): Running {
  let theme = DEFAULT_THEME;
  let dead = false;
  let reading: PageReading | null = null;
  let line: { id: string; ui: OpenIdiomBarLine } | null = null;
  let panelShortcut = '';
  const accent = (): string => THEMES[theme]?.accent ?? THEMES[DEFAULT_THEME]!.accent;

  const host = document.createElement('div');
  host.setAttribute('data-openidiom-ui', '');
  host.setAttribute('data-openidiom-pill', '');
  (document.body ?? document.documentElement).append(host);
  const bar = new OpenIdiomBar(host, {
    theme,
    placeholder: 'Ask about this page',
    // Speech in lives in the side panel. On a page, Space and the microphone stay the page's own.
    features: { mic: false, handsFree: false, voice: true, themes: true, trail: true, marks: true },
  });
  const marks = new Marks({ ink: accent() });
  const flight = new OrbFlight({ colors: themeStops(theme) });

  /* ---- what the person really did ---- */

  // The page shares this DOM and could press the pill's buttons from script. Its events are never
  // trusted, so an ask or a say-so only counts right after a real click or key press.
  let last: { trusted: boolean; at: number } = { trusted: false, at: 0 };
  const track = (e: Event): void => {
    last = { trusted: e.isTrusted, at: performance.now() };
  };
  const tracked = ['pointerdown', 'mousedown', 'click', 'keydown', 'submit'] as const;
  for (const type of tracked) window.addEventListener(type, track, true);
  const personDidIt = (): boolean => last.trusted && performance.now() - last.at < TRUSTED_MS;
  const trustedEvent = (e: Event): boolean => e.isTrusted;

  const send = (msg: FromContent): Promise<unknown> => chrome.runtime.sendMessage(msg).catch(() => null);

  const notice = new Notice((action) => runAction(action), trustedEvent);
  const extras: Extras = addExtras(host, {
    mic: (e) => {
      if (!e.isTrusted) return;
      void send({ t: 'panel' }).then((reply) => {
        if ((reply as { ok?: boolean } | null)?.ok) {
          bar.status('Hold the microphone in the side panel to talk.');
          return;
        }
        notice.show(
          panelShortcut
            ? `Press ${panelShortcut} or click the Open Idiom button in the toolbar, then hold the microphone in the side panel.`
            : 'Open the Open Idiom side panel from the toolbar, then hold the microphone there to talk.',
        );
        placeNotice();
      });
    },
    allow: (on, e) => {
      if (!e.isTrusted) return;
      void send({ t: 'allowSite', on }).then((reply) => {
        const r = (reply ?? {}) as { ok?: boolean; needsPanel?: boolean };
        if (r.needsPanel) {
          notice.show('Chrome asks for this from the side panel.', { label: 'Open the side panel', kind: 'panel' });
          placeNotice();
        }
      });
    },
    close: (e) => {
      if (!e.isTrusted) return;
      void send({ t: 'dismiss' });
      teardown();
    },
  });

  function runAction(action: NoticeAction): void {
    if (action.kind === 'panel') void send({ t: 'panel' });
    else void send(action.section ? { t: 'options', section: action.section } : { t: 'options' });
  }

  // The dock grows as the caption wraps or a say-so card opens, so the notice moves with it.
  const dockWatch = new ResizeObserver(() => {
    if (notice.shown) placeNotice();
  });
  const dockEl = host.shadowRoot?.querySelector('.dock');
  if (dockEl) dockWatch.observe(dockEl);

  function placeNotice(): void {
    try {
      // The whole dock, so the notice clears the pill's caption and any say-so card above it.
      const r = host.shadowRoot?.querySelector('.dock')?.getBoundingClientRect();
      notice.place(r && r.height > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : bar.orbBox());
    } catch {
      // The bar is gone.
    }
  }

  /* ---- the pill to the worker ---- */

  const offs: (() => void)[] = [
    bar.on('ask', (text) => {
      if (!personDidIt()) return;
      notice.hide();
      void send({ t: 'ask', text });
    }),
    bar.on('decide', (approve) => {
      if (!personDidIt()) return;
      void send({ t: 'decide', approve });
    }),
    bar.on('stop', () => void send({ t: 'stop' })),
    bar.on('toggle', (t) => {
      if (typeof t.voice === 'boolean') void send({ t: 'voice', on: t.voice });
    }),
    bar.on('theme', (id) => {
      applyTheme(id);
      void send({ t: 'theme', id });
    }),
    bar.on('look', (l) => {
      if (l.style) marks.setStyle(l.style);
      if (l.note !== undefined) marks.setNotes(l.note);
      void send({ t: 'look', ...(l.style ? { style: l.style } : {}), ...(l.note !== undefined ? { notes: l.note } : {}) });
    }),
    bar.on('open-trail', () => void send({ t: 'panel', tab: 'trail' })),
    bar.on('finding-open', () => void send({ t: 'panel', tab: 'findings' })),
  ];

  function applyTheme(id: string): void {
    theme = Object.hasOwn(THEMES, id) ? id : DEFAULT_THEME;
    bar.setTheme(theme);
    marks.setInk(accent());
    flight.setColors(themeStops(theme));
  }

  function applyPrefs(p: ContentPrefs): void {
    if (p.theme !== theme) applyTheme(p.theme);
    bar.setLook({ style: p.markStyle, note: p.notes });
    marks.setStyle(p.markStyle);
    marks.setNotes(p.notes);
    bar.setToggles({ voice: p.voice });
    bar.setMeter(p.meter);
    extras.setAllowed(p.alwaysAllowed, p.canAlwaysAllow);
    panelShortcut = p.panelShortcut;
  }

  /* ---- reading the page ---- */

  function snapshot(offLimits: string[], maxLinks: number): Snapshot {
    reading = readPage({ page: 'here', offLimits });
    const here: PageInfo = { id: 'here', name: document.title.trim() || location.pathname || 'This page', url: location.href, loaded: true };
    const links = collectLinks({ max: maxLinks }).filter((p) => p.url && new URL(p.url, location.href).origin === location.origin);
    return {
      app: `A website at ${location.host}`,
      page: 'here',
      title: document.title,
      url: location.href,
      lang: document.documentElement.lang || undefined,
      pages: [here, ...links.map((p) => ({ id: p.id, name: p.name, url: p.url, loaded: false, ...(p.about ? { about: p.about } : {}) }))],
      passages: reading.passages.map((p) => ({
        id: p.id,
        page: 'here',
        text: p.text,
        ...(p.heading ? { heading: p.heading } : {}),
        ...(typeof p.bias === 'number' ? { bias: p.bias } : {}),
      })),
      controls: [],
      inView: reading.inView,
      selection: readSelection(reading),
    };
  }

  function mark(passage: string, range: { start: number; end: number }, draw: (r: Range) => Box | void): Box | null {
    const r = reading?.rangeFor(passage, range);
    if (!r) return null;
    const box = draw(r);
    if (box) return box;
    const rect = r.getBoundingClientRect();
    return { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
  }

  /* ---- the worker to the page ---- */

  function onMessage(raw: unknown, sender: chrome.runtime.MessageSender, reply: (value: unknown) => void): boolean {
    if (dead || sender.id !== chrome.runtime.id || !raw || typeof raw !== 'object') return false;
    const msg = raw as ToContent;
    switch (msg.t) {
      case 'ping':
        reply({ ok: true, url: location.href });
        return false;
      case 'open':
        bar.open(msg.focus);
        return false;
      case 'prefs':
        applyPrefs(msg.prefs);
        return false;
      case 'snapshot':
        try {
          reply(snapshot(Array.isArray(msg.offLimits) ? msg.offLimits : [], msg.maxLinks));
        } catch {
          reply(null);
        }
        return false;
      case 'highlight':
        reply(mark(msg.passage, msg.range, (r) => marks.highlight(r, msg.note)));
        return false;
      case 'ink':
        reply(mark(msg.passage, msg.range, (r) => marks.ink(r, msg.shape)));
        return false;
      case 'clear':
        marks.clear(msg.scope);
        reply(true);
        return false;
      case 'scroll':
        reply(runScroll(msg.cmd, reading?.headings));
        return false;
      case 'state':
        bar.setState(msg.state);
        if (msg.state === 'thinking') notice.hide();
        if (msg.state === 'landed' && msg.box) void flight.fly(bar.orbBox(), msg.box).catch(() => undefined);
        return false;
      case 'say':
        line = { id: msg.id, ui: bar.say(msg.text) };
        return false;
      case 'word':
        if (line?.id === msg.id) line.ui.word(msg.index);
        return false;
      case 'sayEnd':
        if (line?.id === msg.id) line.ui.done();
        return false;
      case 'hush':
        bar.hush();
        return false;
      case 'heard':
        bar.heard(msg.text, msg.final);
        return false;
      case 'approval':
        bar.approval(msg.card);
        return false;
      case 'finding':
        bar.finding(msg.finding as Finding);
        return false;
      case 'trail':
        bar.trail(msg.entry as TrailEntry);
        return false;
      case 'history':
        bar.setHistory(msg.items);
        return false;
      case 'status':
        bar.status(msg.text);
        return false;
      case 'notice':
        notice.show(msg.text, msg.action);
        placeNotice();
        return false;
      case 'dismiss':
        teardown();
        return false;
      default:
        return false;
    }
  }
  chrome.runtime.onMessage.addListener(onMessage);

  /** Takes every trace of Open Idiom off the page. Called on dismiss and when the extension goes away. */
  function teardown(): void {
    if (dead) return;
    dead = true;
    chrome.runtime.onMessage.removeListener(onMessage);
    for (const type of tracked) window.removeEventListener(type, track, true);
    for (const off of offs) off();
    dockWatch.disconnect();
    for (const done of [() => extras.destroy(), () => bar.destroy(), () => marks.destroy(), () => flight.destroy(), () => notice.destroy()]) {
      try {
        done();
      } catch {
        // Keep removing the rest.
      }
    }
    host.remove();
    reading = null;
    if (g[GUARD] === running) delete g[GUARD];
  }

  const running: Running = {
    reopen(focus) {
      if (!dead) bar.open(focus);
    },
  };

  void send({ t: 'hello' }).then((prefs) => {
    if (prefs && typeof prefs === 'object' && 'theme' in prefs) applyPrefs(prefs as ContentPrefs);
  });
  return running;
}

if (!g[GUARD]) g[GUARD] = start();
