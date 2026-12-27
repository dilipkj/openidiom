import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createListener, createSpeaker } from '../src/web/voice';
import type { ListenerState } from '../src/web/voice';

/* ---- stand-ins ---- */

interface FakeResult { isFinal: boolean; 0: { transcript: string } }

class FakeRecognition {
  static made: FakeRecognition[] = [];
  static refuse = false;
  lang = '';
  interimResults = false;
  continuous = false;
  maxAlternatives = 0;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  started = 0;
  stopped = 0;
  aborted = 0;
  private results: FakeResult[] = [];
  private at = 0;

  constructor() {
    FakeRecognition.made.push(this);
  }
  start(): void {
    this.started++;
    if (FakeRecognition.refuse) this.onerror?.({ error: 'not-allowed' });
  }
  stop(): void { this.stopped++; }
  abort(): void { this.aborted++; }

  /** The words being heard right now, not settled yet. */
  partial(text: string): void {
    this.results[this.at] = { isFinal: false, 0: { transcript: text } };
    this.onresult?.({ resultIndex: this.at, results: this.results });
  }
  /** The recognizer settles on a phrase. */
  final(text: string): void {
    this.results[this.at] = { isFinal: true, 0: { transcript: text } };
    this.onresult?.({ resultIndex: this.at, results: this.results });
    this.at++;
  }
  end(): void { this.onend?.(); }
  error(code: string): void { this.onerror?.({ error: code }); }
}

class FakeUtterance {
  lang = '';
  rate = 1;
  voice: unknown = null;
  onstart: (() => void) | null = null;
  onboundary: ((e: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(public text: string) {}
  /** The voice reaches the word that starts at this character. */
  boundary(charIndex: number): void { this.onboundary?.({ name: 'word', charIndex }); }
}

class FakeSynth {
  spoken: FakeUtterance[] = [];
  cancelled = 0;
  speak(u: FakeUtterance): void { this.spoken.push(u); }
  cancel(): void { this.cancelled++; }
  getVoices(): { name: string }[] { return [{ name: 'Robin' }, { name: 'Ava' }]; }
}

const last = (): FakeRecognition => FakeRecognition.made[FakeRecognition.made.length - 1]!;

function listen(opts: { pauseMs?: number; lang?: string } = {}) {
  const listener = createListener({ Recognition: FakeRecognition, ...opts });
  const log = { partial: [] as string[], final: [] as string[], submit: [] as string[], state: [] as ListenerState[] };
  listener.on('partial', (t) => log.partial.push(t));
  listener.on('final', (t) => log.final.push(t));
  listener.on('submit', (t) => log.submit.push(t));
  listener.on('state', (s) => log.state.push(s));
  return { listener, log };
}

function speak(opts: { isListening?: () => boolean; rate?: number; voiceName?: string; lang?: string } = {}) {
  const synth = new FakeSynth();
  const speaker = createSpeaker({ synth, Utterance: FakeUtterance, ...opts });
  return { synth, speaker };
}

function line() {
  const words: number[] = [];
  const onEnd = vi.fn();
  return { words, onEnd, handlers: { onWord: (i: number) => { words.push(i); }, onEnd } };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeRecognition.made = [];
  FakeRecognition.refuse = false;
});
afterEach(() => {
  vi.useRealTimers();
});

/* ---- listener ---- */

describe('createListener: hold to talk', () => {
  it('opens a recognizer with interim results and reports listening', () => {
    const { listener, log } = listen({ lang: 'en-GB' });
    expect(listener.supported).toBe(true);
    listener.start('hold');
    expect(FakeRecognition.made).toHaveLength(1);
    expect(last().started).toBe(1);
    expect(last().interimResults).toBe(true);
    expect(last().lang).toBe('en-GB');
    expect(log.state).toEqual(['listening']);
    expect(listener.listening).toBe(true);
    expect(listener.mode).toBe('hold');
  });

  it('submits the joined finals on stop, once the recognizer has ended', () => {
    const { listener, log } = listen();
    listener.start('hold');
    last().partial('what is');
    last().final('What is the Acme');
    last().partial('renewal');
    expect(log.partial).toEqual(['what is', 'What is the Acme renewal']);
    listener.stop();
    expect(last().stopped).toBe(1);
    expect(log.submit).toEqual([]);
    // The last words arrive after stop(), then the recognizer ends.
    last().final(' renewal worth?');
    last().end();
    expect(log.final).toEqual(['What is the Acme', 'What is the Acme renewal worth?']);
    expect(log.submit).toEqual(['What is the Acme renewal worth?']);
    expect(log.state).toEqual(['listening', 'idle']);
    expect(listener.mode).toBeNull();
    vi.advanceTimersByTime(5000);
    expect(log.submit).toHaveLength(1);
  });

  it('does not wait for the end event longer than 600 ms', () => {
    const { listener, log } = listen();
    listener.start('hold');
    last().final('Open deals');
    listener.stop();
    vi.advanceTimersByTime(599);
    expect(log.submit).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(log.submit).toEqual(['Open deals']);
    expect(log.state).toEqual(['listening', 'idle']);
    // A late end event changes nothing.
    FakeRecognition.made[0]!.end();
    expect(log.submit).toHaveLength(1);
  });

  it('does not submit while the key is held, however long the pause', () => {
    const { listener, log } = listen();
    listener.start('hold');
    last().final('Push Acme');
    vi.advanceTimersByTime(10_000);
    expect(log.submit).toEqual([]);
    listener.stop();
    last().end();
    expect(log.submit).toEqual(['Push Acme']);
  });

  it('never submits an empty result', () => {
    const { listener, log } = listen();
    listener.start('hold');
    listener.stop();
    last().end();
    listener.start('hold');
    last().final('   ');
    listener.stop();
    vi.advanceTimersByTime(600);
    expect(log.submit).toEqual([]);
    expect(log.state).toEqual(['listening', 'idle', 'listening', 'idle']);
  });

  it('keeps collecting when the recognizer ends by itself during a hold', () => {
    const { listener, log } = listen();
    listener.start('hold');
    last().final('Move the close date');
    vi.advanceTimersByTime(3000);
    last().end();
    expect(FakeRecognition.made).toHaveLength(2);
    last().final('to the thirtieth');
    listener.stop();
    last().end();
    expect(log.submit).toEqual(['Move the close date to the thirtieth']);
  });
});

describe('createListener: hands-free', () => {
  it('listens continuously and reports every partial', () => {
    const { listener, log } = listen();
    listener.start('handsfree');
    expect(last().continuous).toBe(true);
    expect(last().interimResults).toBe(true);
    last().partial('what');
    last().partial('what is the');
    expect(log.partial).toEqual(['what', 'what is the']);
    expect(log.submit).toEqual([]);
  });

  it('submits after the pause, keeps listening, and submits a second phrase', () => {
    const { listener, log } = listen();
    listener.start('handsfree');
    last().final('What is the Acme renewal worth?');
    vi.advanceTimersByTime(1099);
    expect(log.submit).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(log.submit).toEqual(['What is the Acme renewal worth?']);
    expect(listener.mode).toBe('handsfree');
    expect(listener.listening).toBe(true);
    expect(FakeRecognition.made).toHaveLength(1);
    expect(last().stopped + last().aborted).toBe(0);

    last().partial('push');
    last().final('Push Acme to the 30th.');
    vi.advanceTimersByTime(1100);
    expect(log.submit).toEqual(['What is the Acme renewal worth?', 'Push Acme to the 30th.']);
    expect(log.state).toEqual(['listening']);
  });

  it('holds the submit back while a newer partial is unsettled', () => {
    const { listener, log } = listen();
    listener.start('handsfree');
    last().final('Show me the deals');
    vi.advanceTimersByTime(800);
    last().partial('closing this');
    vi.advanceTimersByTime(5000);
    expect(log.submit).toEqual([]);
    last().final('closing this month');
    vi.advanceTimersByTime(1099);
    expect(log.submit).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(log.submit).toEqual(['Show me the deals closing this month']);
  });

  it('honours a custom pause', () => {
    const { listener, log } = listen({ pauseMs: 300 });
    listener.start('handsfree');
    last().final('Go back');
    vi.advanceTimersByTime(299);
    expect(log.submit).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(log.submit).toEqual(['Go back']);
  });

  it('opens a new recognizer when one ends by itself', () => {
    const { listener, log } = listen();
    listener.start('handsfree');
    vi.advanceTimersByTime(8000);
    last().error('no-speech');
    last().end();
    expect(FakeRecognition.made).toHaveLength(2);
    expect(last().started).toBe(1);
    expect(listener.listening).toBe(true);
    expect(log.state).toEqual(['listening']);
    last().final('Open contacts');
    vi.advanceTimersByTime(1100);
    expect(log.submit).toEqual(['Open contacts']);
  });

  it('stops trying when the recognizer will not stay open', () => {
    const { listener, log } = listen();
    listener.start('handsfree');
    last().end();
    last().end();
    expect(FakeRecognition.made).toHaveLength(3);
    last().end();
    expect(FakeRecognition.made).toHaveLength(3);
    expect(listener.mode).toBeNull();
    expect(log.state).toEqual(['listening', 'idle']);
  });

  it('pause shuts the microphone without leaving hands-free, resume opens it again', () => {
    const { listener, log } = listen();
    listener.start('handsfree');
    const first = last();
    first.final('Half a thought');
    listener.pause();
    expect(first.aborted + first.stopped).toBe(1);
    expect(listener.mode).toBe('handsfree');
    expect(listener.listening).toBe(false);
    expect(log.state).toEqual(['listening', 'idle']);
    // Nothing restarts and nothing is sent while paused, whatever the old recognizer does.
    first.end();
    first.final('ghost words');
    vi.advanceTimersByTime(5000);
    expect(FakeRecognition.made).toHaveLength(1);
    expect(log.submit).toEqual([]);

    listener.resume();
    expect(FakeRecognition.made).toHaveLength(2);
    expect(listener.listening).toBe(true);
    expect(log.state).toEqual(['listening', 'idle', 'listening']);
    last().final('Open reports');
    vi.advanceTimersByTime(1100);
    expect(log.submit).toEqual(['Open reports']);
  });

  it('pause and resume do nothing outside hands-free', () => {
    const { listener, log } = listen();
    listener.pause();
    listener.resume();
    listener.start('hold');
    listener.pause();
    expect(listener.listening).toBe(true);
    listener.resume();
    expect(FakeRecognition.made).toHaveLength(1);
    expect(log.state).toEqual(['listening']);
  });

  it('stop leaves the mode and sends what was heard', () => {
    const { listener, log } = listen();
    listener.start('handsfree');
    last().final('Clear the highlights');
    listener.stop();
    last().end();
    expect(log.submit).toEqual(['Clear the highlights']);
    expect(listener.mode).toBeNull();
    expect(listener.listening).toBe(false);
    expect(log.state).toEqual(['listening', 'idle']);
    // It does not come back.
    vi.advanceTimersByTime(5000);
    expect(FakeRecognition.made).toHaveLength(1);
  });
});

describe('createListener: on this device only', () => {
  let says: Record<string, string> = {};
  let installs: string[] = [];
  let installed: (ok: boolean) => void = () => undefined;
  class LocalRecognition extends FakeRecognition {
    private local = false;
    get processLocally(): boolean { return this.local; }
    set processLocally(on: boolean) { this.local = on; }
    static async available(o: { langs: string[]; processLocally: boolean }): Promise<string> {
      expect(o.processLocally).toBe(true);
      return says[o.langs[0]!] ?? 'unavailable';
    }
    static install(o: { langs: string[]; processLocally: boolean }): Promise<boolean> {
      expect(o.processLocally).toBe(true);
      installs.push(o.langs[0]!);
      return new Promise((done) => { installed = done; });
    }
  }
  const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const local = (opts: Record<string, unknown> = {}) => {
    const got = listen({ lang: 'en', onDevice: true, Recognition: LocalRecognition, ...opts } as never);
    const device: string[] = [];
    got.listener.on('device', (s) => device.push(s));
    return { ...got, device };
  };
  beforeEach(() => { says = {}; installs = []; });

  it('listens here when the language is ready, under a name the browser knows', async () => {
    says = { 'en-US': 'available' };
    const { listener, log } = local();
    listener.start('hold');
    expect(FakeRecognition.made).toHaveLength(0);
    await settle();
    expect(last()).toMatchObject({ processLocally: true, lang: 'en-US', started: 1 });
    last().final('Open deals');
    listener.stop();
    last().end();
    expect(log.submit).toEqual(['Open deals']);
    // Known now, so the next one opens at once.
    listener.start('hold');
    expect(FakeRecognition.made).toHaveLength(2);
  });

  it('fetches the language the first time and records nothing until it is there', async () => {
    says = { 'en-US': 'downloadable' };
    const { listener, log, device } = local();
    listener.start('hold');
    await settle();
    listener.stop();
    listener.start('hold');
    await settle();
    expect(installs).toEqual(['en-US']);
    expect(FakeRecognition.made).toHaveLength(0);
    installed(true);
    await settle();
    expect(device).toEqual(['downloading', 'downloading', 'ready']);
    expect(FakeRecognition.made).toHaveLength(0);
    expect(log.state).toEqual([]);
    listener.start('hold');
    expect(last().started).toBe(1);
  });

  it('refuses rather than send the sound away', async () => {
    const none = local();
    none.listener.start('handsfree');
    await settle();
    expect(none.device).toEqual(['unavailable']);
    expect(none.listener.mode).toBeNull();
    // A browser from before on-device listening has no such property at all.
    const old = listen({ onDevice: true } as never);
    const seen: string[] = [];
    old.listener.on('device', (s) => seen.push(s));
    old.listener.start('hold');
    await settle();
    expect(seen).toEqual(['unavailable']);
    // One that has it and does not keep it never opens.
    says = { 'en-US': 'available' };
    class Forgets extends LocalRecognition { override get processLocally(): boolean { return false; } override set processLocally(_: boolean) { /* no */ } }
    const forgets = local({ Recognition: Forgets });
    forgets.listener.start('hold');
    await settle();
    expect(FakeRecognition.made.map((r) => r.started)).toEqual([0]);
    expect(forgets.device).toEqual(['unavailable']);
  });

  it('is a switch: off it is the browser as before, on it starts the download inside the click', async () => {
    says = { 'en-US': 'downloadable' };
    const { listener, device } = local({ onDevice: false });
    expect(await listener.checkDevice()).toBe('needs-download');
    expect(device).toEqual([]);
    listener.start('hold');
    expect(last()).toMatchObject({ processLocally: false, lang: 'en', started: 1 });
    listener.setOnDevice(true);
    expect(installs).toEqual(['en-US']);
    expect(last().aborted).toBe(1);
    expect(listener.listening).toBe(false);
    installed(false);
    await settle();
    expect(device).toEqual(['downloading', 'unavailable']);
  });

  it('takes a missing language for that, and not for a blocked microphone', async () => {
    says = { 'en-US': 'available' };
    const { listener, log } = local();
    listener.start('hold');
    await settle();
    says = { 'en-US': 'downloadable' };
    last().error('service-not-allowed');
    await settle();
    expect(log.state).toEqual(['listening', 'idle']);
    expect(installs).toEqual(['en-US']);
  });

  it('lets go before the browser answered: nothing opens', async () => {
    says = { 'en-US': 'available' };
    const { listener } = local();
    listener.start('hold');
    listener.stop();
    await settle();
    expect(FakeRecognition.made).toHaveLength(0);
  });
});

describe('createListener: when nothing is heard', () => {
  const quiet = () => {
    const got = listen();
    const trouble: (string | null)[] = [];
    got.listener.on('trouble', (t) => trouble.push(t));
    return { ...got, trouble };
  };
  const open = (): void => (last() as unknown as { onaudiostart(): void }).onaudiostart();

  it('says so after four seconds of an open microphone, and takes it back when sound comes', () => {
    const { listener, trouble } = quiet();
    listener.start('hold');
    // The browser is still asking for permission.
    vi.advanceTimersByTime(20000);
    expect(trouble).toEqual([]);
    open();
    vi.advanceTimersByTime(3900);
    expect(trouble).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(trouble).toEqual(['quiet']);
    (last() as unknown as { onsoundstart(): void }).onsoundstart();
    expect(trouble).toEqual(['quiet', null]);
    vi.advanceTimersByTime(20000);
    expect(trouble).toHaveLength(2);
  });

  it('counts on through a recognizer that gives up on the silence, and keeps quiet once words came', () => {
    const { listener, trouble } = quiet();
    listener.start('hold');
    open();
    vi.advanceTimersByTime(2000);
    last().error('no-speech');
    last().end();
    open();
    vi.advanceTimersByTime(2100);
    expect(trouble).toEqual(['quiet']);
    listener.stop();
    last().end();
    listener.start('hold');
    open();
    last().partial('Open');
    vi.advanceTimersByTime(20000);
    // The first one was never taken back, because the person still had to read it.
    expect(trouble).toEqual(['quiet']);
  });

  it('gives hands-free longer, and stops at once without a microphone', () => {
    const { listener, trouble, log } = quiet();
    listener.start('handsfree');
    open();
    vi.advanceTimersByTime(5000);
    expect(trouble).toEqual([]);
    vi.advanceTimersByTime(5000);
    expect(trouble).toEqual(['quiet']);
    last().error('audio-capture');
    expect(trouble).toEqual(['quiet', 'no-microphone']);
    expect(log.state).toEqual(['listening', 'idle']);
    expect(listener.mode).toBeNull();
  });
});

describe('createListener: when it cannot listen', () => {
  it('reports denied on a not-allowed error and stops', () => {
    const { listener, log } = listen();
    listener.start('handsfree');
    last().final('Something heard');
    last().error('not-allowed');
    last().end();
    vi.advanceTimersByTime(5000);
    expect(log.state).toEqual(['listening', 'denied']);
    expect(log.submit).toEqual([]);
    expect(listener.mode).toBeNull();
    expect(listener.listening).toBe(false);
    expect(FakeRecognition.made).toHaveLength(1);
  });

  it('reports denied when the permission is refused at once', () => {
    FakeRecognition.refuse = true;
    const { listener, log } = listen();
    listener.start('hold');
    expect(log.state).toEqual(['denied']);
    expect(listener.listening).toBe(false);
    listener.stop();
    expect(log.submit).toEqual([]);
  });

  it('other errors do not count as denied', () => {
    const { listener, log } = listen();
    listener.start('hold');
    last().error('network');
    expect(log.state).toEqual(['listening']);
  });

  it('is inert and says unsupported when the platform has no recognizer', () => {
    const g = globalThis as Record<string, unknown>;
    expect(g.SpeechRecognition).toBeUndefined();
    expect(g.webkitSpeechRecognition).toBeUndefined();
    const listener = createListener();
    const states: ListenerState[] = [];
    const submits: string[] = [];
    listener.on('state', (s) => states.push(s));
    listener.on('submit', (t) => submits.push(t));
    expect(listener.supported).toBe(false);
    listener.start('hold');
    listener.stop();
    listener.start('handsfree');
    listener.pause();
    listener.resume();
    listener.stop();
    vi.advanceTimersByTime(5000);
    expect(states).toEqual(['unsupported']);
    expect(submits).toEqual([]);
    expect(listener.listening).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('picks up the browser recognizer when no stand-in is given', () => {
    const g = globalThis as Record<string, unknown>;
    g.webkitSpeechRecognition = FakeRecognition;
    try {
      const listener = createListener();
      expect(listener.supported).toBe(true);
      listener.start('hold');
      expect(FakeRecognition.made).toHaveLength(1);
    } finally {
      delete g.webkitSpeechRecognition;
    }
  });

  it('unsubscribes', () => {
    const { listener } = listen();
    const heard: string[] = [];
    const off = listener.on('partial', (t) => heard.push(t));
    listener.start('hold');
    last().partial('one');
    off();
    last().partial('one two');
    expect(heard).toEqual(['one']);
  });
});

/* ---- speaker ---- */

describe('createSpeaker', () => {
  it('speaks queued lines in order, one at a time', () => {
    const { synth, speaker } = speak({ lang: 'en-US', rate: 1.1, voiceName: 'Ava' });
    const a = line();
    const b = line();
    const order: string[] = [];
    a.onEnd.mockImplementation(() => order.push('a'));
    b.onEnd.mockImplementation(() => order.push('b'));
    expect(speaker.supported).toBe(true);
    expect(speaker.speaking).toBe(false);

    speaker.speak('Opening Deals.', a.handlers);
    speaker.speak('Here. $48,000, closing January 15.', b.handlers);
    expect(speaker.speaking).toBe(true);
    expect(synth.spoken.map((u) => u.text)).toEqual(['Opening Deals.']);
    expect(synth.spoken[0]!.lang).toBe('en-US');
    expect(synth.spoken[0]!.rate).toBe(1.1);
    expect(synth.spoken[0]!.voice).toEqual({ name: 'Ava' });

    synth.spoken[0]!.onend?.();
    expect(order).toEqual(['a']);
    expect(synth.spoken.map((u) => u.text)).toEqual(['Opening Deals.', 'Here. $48,000, closing January 15.']);
    expect(speaker.speaking).toBe(true);

    synth.spoken[1]!.onend?.();
    expect(order).toEqual(['a', 'b']);
    expect(speaker.speaking).toBe(false);
  });

  it('takes onWord from the boundary events of the utterance', () => {
    const { synth, speaker } = speak();
    const l = line();
    speaker.speak('Here. $48,000, closing January 15.', l.handlers);
    const u = synth.spoken[0]!;
    u.onstart?.();
    u.boundary(0);
    vi.advanceTimersByTime(250);
    u.boundary(6);
    u.boundary(6);
    vi.advanceTimersByTime(300);
    u.boundary(15);
    // Long gaps between boundaries never start the fallback once the voice has led.
    vi.advanceTimersByTime(2000);
    expect(l.words).toEqual([0, 1, 2]);
    u.boundary(23);
    u.boundary(31);
    expect(l.words).toEqual([0, 1, 2, 3, 4]);
    expect(l.onEnd).not.toHaveBeenCalled();
    u.onend?.();
    expect(l.words).toEqual([0, 1, 2, 3, 4]);
    expect(l.onEnd).toHaveBeenCalledTimes(1);
  });

  it('paces the words itself when no boundary arrives within 400 ms', () => {
    const { synth, speaker } = speak();
    const l = line();
    speaker.speak('Done. Acme now closes January 30.', l.handlers);
    const u = synth.spoken[0]!;
    vi.advanceTimersByTime(399);
    expect(l.words).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(l.words).toEqual([0]);
    vi.advanceTimersByTime(190);
    expect(l.words).toEqual([0, 1]);
    vi.advanceTimersByTime(190 * 4 + 120);
    expect(l.words).toEqual([0, 1, 2, 3, 4, 5]);
    // The voice is still talking: the line ends when it does, not when the clock runs out.
    expect(l.onEnd).not.toHaveBeenCalled();
    // A boundary that turns up late is ignored.
    u.boundary(0);
    expect(l.words).toEqual([0, 1, 2, 3, 4, 5]);
    u.onend?.();
    expect(l.onEnd).toHaveBeenCalledTimes(1);
  });

  it('counts the 400 ms from the moment the utterance starts', () => {
    const { synth, speaker } = speak();
    const l = line();
    speaker.speak('Left as it is.', l.handlers);
    vi.advanceTimersByTime(300);
    synth.spoken[0]!.onstart?.();
    vi.advanceTimersByTime(399);
    expect(l.words).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(l.words).toEqual([0]);
  });

  it('gives long words a little more time', () => {
    const { speaker } = speak();
    const l = line();
    speaker.speak('Unquestionably so', l.handlers);
    vi.advanceTimersByTime(400);
    expect(l.words).toEqual([0]);
    vi.advanceTimersByTime(200);
    expect(l.words).toEqual([0]);
    vi.advanceTimersByTime(110);
    expect(l.words).toEqual([0, 1]);
  });

  it('completes the caption when the voice ends before every word was reported', () => {
    const { synth, speaker } = speak();
    const l = line();
    speaker.speak('Bulk email is not something I can send.', l.handlers);
    synth.spoken[0]!.boundary(0);
    synth.spoken[0]!.onend?.();
    expect(l.words).toEqual([0, 7]);
    expect(l.onEnd).toHaveBeenCalledTimes(1);
  });

  it('waits while the listener is open, trying again every 350 ms', () => {
    let open = true;
    const isListening = vi.fn(() => open);
    const { synth, speaker } = speak({ isListening });
    const l = line();
    speaker.speak('Opening Deals.', l.handlers);
    expect(isListening).toHaveBeenCalledTimes(1);
    expect(synth.spoken).toHaveLength(0);
    expect(speaker.speaking).toBe(true);
    vi.advanceTimersByTime(349);
    expect(isListening).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(isListening).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(350);
    expect(isListening).toHaveBeenCalledTimes(3);
    expect(synth.spoken).toHaveLength(0);
    expect(l.words).toEqual([]);

    open = false;
    vi.advanceTimersByTime(350);
    expect(synth.spoken.map((u) => u.text)).toEqual(['Opening Deals.']);
    synth.spoken[0]!.boundary(0);
    synth.spoken[0]!.boundary(8);
    synth.spoken[0]!.onend?.();
    expect(l.words).toEqual([0, 1]);
    expect(l.onEnd).toHaveBeenCalledTimes(1);
  });

  it('gives up on sound after 4 s and paces the words silently', () => {
    const isListening = vi.fn(() => true);
    const { synth, speaker } = speak({ isListening });
    const l = line();
    const next = line();
    speaker.speak('Move Acme to close January 30?', l.handlers);
    speaker.speak('Approve?', next.handlers);
    vi.advanceTimersByTime(3999);
    expect(synth.spoken).toHaveLength(0);
    expect(l.words).toEqual([]);
    expect(isListening).toHaveBeenCalledTimes(12);
    vi.advanceTimersByTime(1);
    expect(isListening).toHaveBeenCalledTimes(13);
    expect(l.words).toEqual([0]);
    // 190 ms a word, except that January has seven letters and holds 14 ms longer, as any word over six does.
    vi.advanceTimersByTime(190 * 4 + 203);
    expect(l.words).toEqual([0, 1, 2, 3, 4]);
    vi.advanceTimersByTime(1);
    expect(l.words).toEqual([0, 1, 2, 3, 4, 5]);
    expect(l.onEnd).not.toHaveBeenCalled();
    vi.advanceTimersByTime(189);
    expect(l.onEnd).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(l.onEnd).toHaveBeenCalledTimes(1);
    // No sound was ever asked for, and the next line gets its own patience.
    expect(synth.spoken).toHaveLength(0);
    expect(next.words).toEqual([]);
    vi.advanceTimersByTime(4000);
    expect(next.words).toEqual([0]);
    expect(next.onEnd).not.toHaveBeenCalled();
    // "Approve?" is eight characters: 190 + 2 * 14 ms.
    vi.advanceTimersByTime(218);
    expect(next.onEnd).toHaveBeenCalledTimes(1);
    expect(speaker.speaking).toBe(false);
  });

  it('tries again every 350 ms when the voice is refused as busy', () => {
    const { synth, speaker } = speak();
    const l = line();
    speaker.speak('Opening Deals.', l.handlers);
    expect(synth.spoken).toHaveLength(1);
    synth.spoken[0]!.onerror?.({ error: 'audio-busy' });
    vi.advanceTimersByTime(349);
    expect(synth.spoken).toHaveLength(1);
    expect(l.words).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(synth.spoken.map((u) => u.text)).toEqual(['Opening Deals.', 'Opening Deals.']);
    // A late event from the refused utterance changes nothing.
    synth.spoken[0]!.onend?.();
    synth.spoken[0]!.boundary(8);
    expect(l.onEnd).not.toHaveBeenCalled();
    expect(l.words).toEqual([]);
    synth.spoken[1]!.boundary(0);
    synth.spoken[1]!.boundary(8);
    synth.spoken[1]!.onend?.();
    expect(l.words).toEqual([0, 1]);
    expect(l.onEnd).toHaveBeenCalledTimes(1);
  });

  it('gives up to a silent caption when the voice stays busy for 4 s', () => {
    const { synth, speaker } = speak();
    const l = line();
    speaker.speak('Opening Deals.', l.handlers);
    for (let i = 0; i < 12; i++) {
      synth.spoken[i]!.onerror?.({ error: 'audio-busy' });
      // Eleven waits of 350 ms, then the 150 ms left of the 4 s.
      vi.advanceTimersByTime(i < 11 ? 350 : 150);
      expect(synth.spoken).toHaveLength(i + 2);
    }
    expect(l.words).toEqual([]);
    synth.spoken[12]!.onerror?.({ error: 'audio-busy' });
    expect(l.words).toEqual([0]);
    vi.advanceTimersByTime(1000);
    expect(l.words).toEqual([0, 1]);
    expect(l.onEnd).toHaveBeenCalledTimes(1);
    expect(synth.spoken).toHaveLength(13);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('falls back to silent pacing when the voice fails', () => {
    const { synth, speaker } = speak();
    const l = line();
    speaker.speak('Left as it is.', l.handlers);
    synth.spoken[0]!.onerror?.({ error: 'not-allowed' });
    expect(l.words).toEqual([0]);
    vi.advanceTimersByTime(190 * 3);
    expect(l.words).toEqual([0, 1, 2, 3]);
    vi.advanceTimersByTime(190);
    expect(l.onEnd).toHaveBeenCalledTimes(1);
    // A stray end event after that is not a second ending.
    synth.spoken[0]!.onend?.();
    expect(l.onEnd).toHaveBeenCalledTimes(1);
  });

  it('calls onEnd exactly once however the utterance signals it', () => {
    const { synth, speaker } = speak();
    const l = line();
    speaker.speak('Opening Deals.', l.handlers);
    synth.spoken[0]!.onend?.();
    synth.spoken[0]!.onend?.();
    synth.spoken[0]!.onerror?.({ error: 'interrupted' });
    vi.advanceTimersByTime(20_000);
    expect(l.onEnd).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not let a voice that never ends hold up the queue', () => {
    const { synth, speaker } = speak();
    const a = line();
    const b = line();
    speaker.speak('Opening Deals.', a.handlers);
    speaker.speak('Here.', b.handlers);
    vi.advanceTimersByTime(60_000);
    expect(a.onEnd).toHaveBeenCalledTimes(1);
    expect(synth.spoken.map((u) => u.text)).toContain('Here.');
  });

  it('ends an empty line at once', () => {
    const { synth, speaker } = speak();
    const l = line();
    speaker.speak('   ', l.handlers);
    expect(l.onEnd).toHaveBeenCalledTimes(1);
    expect(l.words).toEqual([]);
    expect(synth.spoken).toHaveLength(0);
    expect(speaker.speaking).toBe(false);
  });

  it('cancel empties the queue, silences the voice and calls nothing afterwards', () => {
    const { synth, speaker } = speak();
    const a = line();
    const b = line();
    speaker.speak('Here. $48,000, closing January 15.', a.handlers);
    speaker.speak('Anything else?', b.handlers);
    synth.spoken[0]!.boundary(0);
    expect(a.words).toEqual([0]);

    speaker.cancel();
    expect(synth.cancelled).toBe(1);
    expect(speaker.speaking).toBe(false);
    // The browser reports the cut-off utterance as ended or failed. Neither reaches the handlers.
    synth.spoken[0]!.boundary(6);
    synth.spoken[0]!.onerror?.({ error: 'interrupted' });
    synth.spoken[0]!.onend?.();
    vi.advanceTimersByTime(30_000);
    expect(a.words).toEqual([0]);
    expect(a.onEnd).not.toHaveBeenCalled();
    expect(b.words).toEqual([]);
    expect(b.onEnd).not.toHaveBeenCalled();
    expect(synth.spoken).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);

    // It still works afterwards.
    const c = line();
    speaker.speak('Opening Deals.', c.handlers);
    expect(synth.spoken).toHaveLength(2);
    synth.spoken[1]!.onend?.();
    expect(c.onEnd).toHaveBeenCalledTimes(1);
  });

  it('cancel stops a line that is waiting for the listener, and one being paced', () => {
    const { synth, speaker } = speak({ isListening: () => true });
    const waiting = line();
    speaker.speak('Opening Deals.', waiting.handlers);
    vi.advanceTimersByTime(700);
    speaker.cancel();
    vi.advanceTimersByTime(10_000);
    expect(synth.spoken).toHaveLength(0);
    expect(waiting.words).toEqual([]);
    expect(waiting.onEnd).not.toHaveBeenCalled();

    const paced = line();
    speaker.speak('Move Acme to close January 30?', paced.handlers);
    vi.advanceTimersByTime(4000 + 190);
    expect(paced.words).toEqual([0, 1]);
    speaker.cancel();
    vi.advanceTimersByTime(10_000);
    expect(paced.words).toEqual([0, 1]);
    expect(paced.onEnd).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is inert when the platform has no speech synthesis', () => {
    const g = globalThis as Record<string, unknown>;
    expect(g.speechSynthesis).toBeUndefined();
    const speaker = createSpeaker();
    const l = line();
    expect(speaker.supported).toBe(false);
    speaker.speak('Opening Deals.', l.handlers);
    speaker.cancel();
    vi.advanceTimersByTime(10_000);
    expect(speaker.speaking).toBe(false);
    expect(l.words).toEqual([]);
    expect(l.onEnd).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
