/*
 * Voice uses the browser's own speech services by default. TinyASR can listen on this device.
 * A VoiceSource can speak a line, with the browser's voice as a backup.
 * Both sides take stand-ins (opts.Recognition, opts.synth, opts.Utterance), so they can be driven
 * without a microphone or a speaker. Those are duck-typed, which is why they are typed loosely.
 */

import type { VoiceSource } from '../providers/speech';
import { TinyASR } from './tinyasr';
import type { TinyASROptions } from './tinyasr';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

type Timer = ReturnType<typeof setTimeout>;

/* ------------------------------------------------------------------ */
/* Listener                                                            */
/* ------------------------------------------------------------------ */

export type ListenMode = 'hold' | 'handsfree';
export type ListenerState = 'idle' | 'listening' | 'denied' | 'unsupported';

/**
 * Listening on this device, with nothing sent anywhere. unknown: not asked yet. needs-download: the browser can,
 * once it has fetched the language. unavailable: it cannot, for this language or at all.
 */
export type DeviceState = 'unknown' | 'unavailable' | 'needs-download' | 'downloading' | 'ready';

/** Unclear means the recognizer withdrew its tentative words without settling on an ask. */
export type ListenTrouble = 'quiet' | 'no-microphone' | 'unclear';

export interface ListenerEvents {
  /** The phrase so far, with its unsettled tail. */
  partial: string;
  /** The phrase so far, settled words only. */
  final: string;
  /** A finished phrase, ready to be asked. Never empty. */
  submit: string;
  state: ListenerState;
  /** Only while listening on this device was asked for. */
  device: DeviceState;
  /** Why no words are coming. Null once there is sound after all. */
  trouble: ListenTrouble | null;
}

export interface ListenerOptions {
  /** BCP 47 tag. Defaults to the browser language. */
  lang?: string;
  /** Always local. Takes precedence over browser recognition. */
  tinyASR?: TinyASROptions;
  /** A SpeechRecognition constructor. Default: the browser's. */
  Recognition?: Loose;
  /** Hands-free: how long a phrase must stay settled before it is sent. Default 1100 ms. */
  pauseMs?: number;
  /**
   * Turn speech into words on this device only. Where the browser cannot, nothing is recorded: it never
   * falls back to a service. Default false, which leaves it to the browser, and most send the sound away.
   */
  onDevice?: boolean;
}

export interface Listener {
  readonly supported: boolean;
  /** Listening on this device only is in force. */
  readonly onDevice: boolean;
  readonly device: DeviceState;
  /** Whether this browser could listen on this device. Nothing is downloaded. */
  checkDevice(): Promise<DeviceState>;
  /** Call it from a click: turning it on fetches the language the first time, and browsers want a person behind that. */
  setOnDevice(on: boolean): void;
  /** True while a recognizer is open. */
  readonly listening: boolean;
  /** The mode in force. Hands-free stays in force while paused. */
  readonly mode: ListenMode | null;
  start(mode: ListenMode): void;
  /** Hold: send what was heard. Hands-free: send what was heard and leave the mode. */
  stop(): void;
  /** Hands-free only: shut the microphone, drop what is unsent, stay in the mode. */
  pause(): void;
  resume(): void;
  /** Discard any unfinished phrase and release the microphone and any local model. */
  destroy(): void;
  on<K extends keyof ListenerEvents>(event: K, fn: (payload: ListenerEvents[K]) => void): () => void;
}

/** After stop() the recognizer still owes its last words. Wait this long for them, no longer. */
const CLOSE_WAIT_MS = 600;
/** Give a local decoder time to finish on a slow device. Never submit a partial on timeout. */
const LOCAL_CLOSE_WAIT_MS = 5000;
/** A recognizer that ends this soon after opening did not really open. Three in a row and we stop trying. */
const QUICK_END_MS = 400;
const QUICK_END_LIMIT = 3;
/** This long with the microphone open and no sound at all, and the person should know. */
const QUIET_MS = 4000;
/** Hands-free is on for as long as the person likes, so silence means less there. */
const QUIET_HANDSFREE_MS = 9000;

/** Every way of naming the language that a browser's own list may use, best first. */
function langsFor(lang: string | undefined): string[] {
  const own: readonly string[] = typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language];
  const want = lang || own[0] || 'en-US';
  const base = want.split('-')[0]!.toLowerCase();
  const out = [want, ...own.filter((l) => l?.split('-')[0]?.toLowerCase() === base)];
  try {
    const full = new Intl.Locale(want).maximize();
    if (full.region) out.push(`${full.language}-${full.region}`);
  } catch {
    // Not a language tag. The browser will say so.
  }
  return [...new Set(out)];
}

const join = (a: string, b: string, joined = false): string => (a + (joined ? '' : ' ') + b).replace(/\s+/g, ' ').trim();

export function createListener(opts: ListenerOptions = {}): Listener {
  const g = globalThis as Loose;
  const tiny = opts.tinyASR === undefined ? null : new TinyASR(opts.tinyASR, opts.lang || g.navigator?.language || 'en-US', {
    ready() {
      setDevice('ready');
      if (mode && !closing && !paused && !rec) open();
    },
    open() { micOpen(); setState('listening'); },
    result: accept,
    end: onEnd,
    error: (error) => onError({ error }),
  });
  const Recognition: Loose = tiny ? null : opts.Recognition ?? g.SpeechRecognition ?? g.webkitSpeechRecognition;
  const supported = tiny ? tiny.supported : typeof Recognition === 'function';
  const pauseMs = opts.pauseMs ?? 1100;
  const canLocal = !tiny && supported && !!Recognition.prototype && 'processLocally' in Recognition.prototype && typeof Recognition.available === 'function';
  let onDevice = !!tiny || opts.onDevice === true;
  let device: DeviceState = tiny?.supported ? 'needs-download' : canLocal ? 'unknown' : 'unavailable';
  let localLang = '';

  const subs: { [K in keyof ListenerEvents]: Set<(payload: ListenerEvents[K]) => void> } = {
    partial: new Set(), final: new Set(), submit: new Set(), state: new Set(), device: new Set(), trouble: new Set(),
  };
  let state: ListenerState = 'idle';
  let destroyed = false;
  let mode: ListenMode | null = null;
  let rec: Loose = null;
  let heard = '';
  let tail = '';
  let paused = false;
  let closing = false;
  let flushTimer: Timer | undefined;
  let closeTimer: Timer | undefined;
  let openedAt = 0;
  let quickEnds = 0;
  let quietTimer: Timer | undefined;
  let trouble: ListenTrouble | null = null;
  /** Something came in since the microphone was asked for. */
  let sound = false;

  function emit<K extends keyof ListenerEvents>(event: K, payload: ListenerEvents[K]): void {
    for (const fn of [...subs[event]]) fn(payload);
  }
  function setState(next: ListenerState): void {
    // Every refusal must turn hands-free back off, even if no attempt reached 'listening'.
    if (next === state && next !== 'denied') return;
    state = next;
    emit('state', next);
  }

  function setTrouble(next: ListenTrouble | null): void {
    if (next === trouble) return;
    trouble = next;
    emit('trouble', next);
  }

  function heardSound(): void {
    sound = true;
    clearTimeout(quietTimer);
    setTrouble(null);
  }

  /** Counts from when the microphone is really open, so a permission prompt is not taken for silence. */
  function micOpen(): void {
    if (sound || quietTimer !== undefined) return;
    quietTimer = setTimeout(() => { if (rec && !sound && !closing) setTrouble('quiet'); }, mode === 'handsfree' ? QUIET_HANDSFREE_MS : QUIET_MS);
  }

  /* ---- on this device ---- */

  function setDevice(next: DeviceState): void {
    if (next === device) return;
    device = next;
    if (onDevice) emit('device', next);
  }

  let checking: Promise<DeviceState> | null = null;
  function checkDevice(): Promise<DeviceState> {
    if (!canLocal || device === 'downloading' || device === 'ready') return Promise.resolve(device);
    return checking ??= (async () => {
      const says: Record<string, DeviceState> = { available: 'ready', downloadable: 'needs-download', downloading: 'needs-download' };
      let found: DeviceState = 'unavailable';
      for (const lang of langsFor(opts.lang)) {
        try {
          found = says[await Recognition.available({ langs: [lang], processLocally: true })] ?? 'unavailable';
        } catch {
          // Not a name this browser knows. The next one may be.
        }
        if (found === 'unavailable') continue;
        localLang = lang;
        break;
      }
      checking = null;
      // A click may have started the download while the browser was still answering.
      if ((device as DeviceState) !== 'downloading') device = found;
      return device;
    })();
  }

  /** Fetches the language. Asked for again while it is on its way, a browser answers when it has arrived. */
  function fetchDevice(): void {
    if (device === 'downloading' || typeof Recognition.install !== 'function') return;
    let done: Promise<boolean>;
    try {
      done = Promise.resolve(Recognition.install({ langs: [localLang], processLocally: true }));
    } catch {
      done = Promise.resolve(false);
    }
    setDevice('downloading');
    void done.catch(() => false).then((ok) => { setDevice(ok ? 'ready' : 'unavailable'); });
  }

  /** Every on-device start goes through here. True: the language is ready to listen with. */
  async function readyDevice(): Promise<boolean> {
    const now = await checkDevice();
    if (now === 'needs-download') fetchDevice();
    // The person asked again, so what they were told last time is said again.
    else if (now !== 'ready') emit('device', now);
    return now === 'ready';
  }

  function setOnDevice(on: boolean): void {
    if (destroyed || tiny || on === onDevice) return;
    onDevice = on;
    if (on) {
      // Known already, the download can start inside the click itself.
      if (device === 'needs-download') fetchDevice();
      else void readyDevice();
    }
    // What is open now would still be listening the old way.
    if (mode && rec) { const was = mode; drop(); reset(); setState('idle'); if (was === 'handsfree') start(was); }
  }

  function drop(): void {
    const r = rec;
    rec = null;
    if (!r) return;
    if (tiny) { tiny.abort(); return; }
    r.onresult = r.onerror = r.onend = r.onstart = r.onaudiostart = r.onsoundstart = r.onspeechstart = null;
    try {
      if (typeof r.abort === 'function') r.abort();
      else r.stop();
    } catch {
      // Already stopped.
    }
  }

  function reset(): void {
    clearTimeout(flushTimer);
    clearTimeout(closeTimer);
    clearTimeout(quietTimer);
    quietTimer = undefined;
    sound = false;
    // Said once per time of listening. It stays on screen until it is read, so nothing is taken back here.
    trouble = null;
    heard = '';
    tail = '';
    paused = false;
    closing = false;
    mode = null;
  }

  function open(): void {
    if (tiny) {
      rec = tiny;
      void tiny.start();
      return;
    }
    const r = new Recognition();
    rec = r;
    openedAt = Date.now();
    if (opts.lang) r.lang = opts.lang;
    if (onDevice) {
      r.processLocally = true;
      // A browser that does not take it would send the sound to a service, and nobody would know.
      if (r.processLocally !== true) {
        rec = null;
        reset();
        setDevice('unavailable');
        setState('idle');
        return;
      }
      r.lang = localLang;
    }
    r.interimResults = true;
    // Also for hold to talk: a breath in the middle of a sentence should not end it.
    r.continuous = true;
    r.maxAlternatives = 1;
    r.onresult = (e: Loose) => { if (rec === r) onResult(e); };
    r.onerror = (e: Loose) => { if (rec === r) onError(e); };
    r.onend = () => { if (rec === r) onEnd(); };
    r.onstart = r.onaudiostart = () => { if (rec === r) micOpen(); };
    r.onsoundstart = r.onspeechstart = () => { if (rec === r) heardSound(); };
    try {
      r.start();
    } catch {
      drop();
      reset();
      setState('idle');
    }
  }

  /** Hands-free: send the phrase once it has stayed settled for pauseMs. An unsettled tail holds it back. */
  function settleSoon(): void {
    clearTimeout(flushTimer);
    if (mode !== 'handsfree' || closing || paused || !heard || tail) return;
    flushTimer = setTimeout(() => {
      const text = heard;
      heard = '';
      tail = '';
      if (text) emit('submit', text);
    }, pauseMs);
  }

  function onResult(e: Loose): void {
    let settled = '';
    let loose = '';
    const results = e?.results ?? [];
    for (let i = e?.resultIndex ?? 0; i < results.length; i++) {
      const result = results[i];
      const text: string = result?.[0]?.transcript ?? '';
      if (result?.isFinal) settled += ` ${text}`;
      else loose += ` ${text}`;
    }
    accept(settled, loose);
  }

  function accept(settled: string, loose: string, joined = false): void {
    tail = loose.replace(/\s+/g, ' ').trim();
    if (tail || settled.trim()) heardSound();
    if (settled.trim()) {
      heard = join(heard, settled, joined);
      emit('final', heard);
    }
    if (tail) emit('partial', join(heard, tail, joined));
    settleSoon();
  }

  function onError(e: Loose): void {
    const code = e?.error;
    if (code === 'tinyasr') {
      drop();
      tiny?.destroy();
      reset();
      setState('idle');
      setDevice('unavailable');
      return;
    }
    if (code === 'audio-capture') {
      drop();
      reset();
      setState('idle');
      emit('trouble', 'no-microphone');
      return;
    }
    if (onDevice && (code === 'service-not-allowed' || code === 'language-not-supported')) {
      // The language went away since it was checked. Nothing was heard, and nothing was sent.
      drop();
      reset();
      setState('idle');
      device = 'unknown';
      void readyDevice();
      return;
    }
    if (code !== 'not-allowed' && code !== 'service-not-allowed') return;
    drop();
    reset();
    setState('denied');
  }

  function onEnd(): void {
    rec = null;
    if (closing) { close(); return; }
    if (mode === null || paused) return;
    // It ended by itself: silence, a network blip, the browser's own time limit. Open another.
    tail = '';
    settleSoon();
    quickEnds = Date.now() - openedAt < QUICK_END_MS ? quickEnds + 1 : 0;
    if (quickEnds < QUICK_END_LIMIT) open();
    else if (mode === 'handsfree') close();
  }

  function close(): void {
    // TinyASR's partial can change on the last pass. Only its commits can become asks.
    const text = tiny ? heard : join(heard, tail);
    const unclear = tiny && mode === 'hold' && sound && !text;
    drop();
    reset();
    setState('idle');
    if (text) emit('submit', text);
    else if (unclear) emit('trouble', 'unclear');
  }

  function resume(): void {
    if (mode !== 'handsfree' || !paused) return;
    paused = false;
    quickEnds = 0;
    begin();
  }

  function begin(): void {
    if (tiny) {
      if (device === 'ready') open();
      else if (device !== 'downloading') { setDevice('downloading'); tiny.load(); }
      return;
    }
    if (!onDevice || device === 'ready') {
      open();
      if (rec) setState('listening');
      return;
    }
    const was = mode;
    void readyDevice().then((ready) => {
      // Let go before the answer came, or something else has started since.
      if (mode !== was || closing || paused || rec || !onDevice) return;
      if (ready) { open(); if (rec) setState('listening'); }
      else reset();
    });
  }

  function start(next: ListenMode): void {
    if (destroyed) return;
    if (!supported) { setState('unsupported'); return; }
    if (next !== 'hold' && next !== 'handsfree') return;
    if (mode === next && !closing) {
      resume();
      return;
    }
    // Web Speech can use its last tail. A new press cancels an unfinished TinyASR pass.
    if (closing && !tiny) close();
    drop();
    reset();
    mode = next;
    quickEnds = 0;
    begin();
  }

  function stop(): void {
    if (mode === null || closing) return;
    clearTimeout(flushTimer);
    if (!rec) { close(); return; }
    closing = true;
    closeTimer = tiny ? setTimeout(() => onError({ error: 'tinyasr' }), LOCAL_CLOSE_WAIT_MS) : setTimeout(close, CLOSE_WAIT_MS);
    try {
      rec.stop();
    } catch {
      if (tiny) onError({ error: 'tinyasr' });
      else close();
    }
  }

  function pause(): void {
    if (mode !== 'handsfree' || paused || closing) return;
    paused = true;
    clearTimeout(flushTimer);
    heard = '';
    tail = '';
    drop();
    setState('idle');
  }

  function destroy(): void {
    destroyed = true;
    drop();
    reset();
    tiny?.destroy();
    for (const set of Object.values(subs)) set.clear();
  }

  function on<K extends keyof ListenerEvents>(event: K, fn: (payload: ListenerEvents[K]) => void): () => void {
    const set = subs[event] as Set<(payload: ListenerEvents[K]) => void>;
    set.add(fn);
    return () => { set.delete(fn); };
  }

  return {
    supported,
    get listening() { return rec !== null; },
    get mode() { return mode; },
    get onDevice() { return onDevice; },
    get device() { return device; },
    checkDevice, setOnDevice,
    start, stop, pause, resume, destroy, on,
  };
}

/* ------------------------------------------------------------------ */
/* Speaker                                                             */
/* ------------------------------------------------------------------ */

export interface SpeakHandlers {
  /** A word is being said. Index into the line's words, split on white space. */
  onWord?(index: number): void;
  /** The line is over. Called once per line, never after cancel(). */
  onEnd?(): void;
}

export interface SpeakerOptions {
  /** A speechSynthesis object. Default: the browser's. */
  synth?: Loose;
  /** A SpeechSynthesisUtterance constructor. Default: the browser's. */
  Utterance?: Loose;
  lang?: string;
  rate?: number;
  voiceName?: string;
  /** Never pick a browser voice that sends the line to a server. Default false. */
  localOnly?: boolean;
  /** The voice to try first, looked up for each line. The browser's voice speaks when there is none or it fails. */
  source?: () => VoiceSource | null | undefined;
  /** Plays decoded audio. Default: Web Audio, which a page's media rules do not block. */
  play?: PlayAudio;
  /** True while a microphone is open. Speech waits for it to close. */
  isListening?: () => boolean;
}

export interface Playing {
  /** Length in seconds. */
  duration: number;
  ended: Promise<void>;
  stop(): void;
}
export type PlayAudio = (audio: ArrayBuffer) => Promise<Playing>;

export interface Speaker {
  readonly supported: boolean;
  /** True from speak() until the last queued line has ended. */
  readonly speaking: boolean;
  speak(text: string, handlers?: SpeakHandlers): void;
  /** Empties the queue and silences the voice. No handler is called afterwards. */
  cancel(): void;
}

const MIC_RETRY_MS = 350;
const MIC_PATIENCE_MS = 4000;
const BOUNDARY_WAIT_MS = 400;
const WORD_MS = 190;
/** A voice source slower than this loses the line to the browser's voice. */
const SOURCE_WAIT_MS = 3000;

let audioOut: AudioContext | null = null;

const playWebAudio: PlayAudio = async (audio) => {
  audioOut ??= new AudioContext();
  const ctx = audioOut;
  if (ctx.state !== 'running') {
    // Without a click or a key press on this page, resume() can stay pending for good.
    await Promise.race([ctx.resume(), new Promise((done) => setTimeout(done, 300))]);
    if ((ctx.state as string) !== 'running') throw new Error('The page may not play sound yet.');
  }
  const buffer = await ctx.decodeAudioData(audio);
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.connect(ctx.destination);
  const ended = new Promise<void>((done) => { node.onended = () => done(); });
  node.start();
  return {
    duration: buffer.duration,
    ended,
    stop() {
      try {
        node.stop();
      } catch {
        // Already over.
      }
    },
  };
};

/** How natural a browser voice sounds, going by the words makers put in the names. 0: nothing known. */
function naturalness(name: string): number {
  if (/\b(natural|neural)\b/i.test(name)) return 4;
  if (/\bpremium\b/i.test(name)) return 3;
  if (/\benhanced\b/i.test(name)) return 2;
  return /^google\b/i.test(name) ? 1 : 0;
}

/**
 * The most natural browser voice for the language, or null to leave the choice to the browser. Only
 * voices whose names promise something better than the default are picked.
 */
export function bestVoice<V extends { name?: string; lang?: string; localService?: boolean }>(voices: readonly V[], lang: string, localOnly = false): V | null {
  const tag = (s: string | undefined): string => String(s ?? '').replace('_', '-').toLowerCase();
  const want = tag(lang);
  const base = want.split('-')[0];
  let best: V | null = null;
  let top = 0;
  for (const v of voices) {
    if (!base || tag(v?.lang).split('-')[0] !== base || (localOnly && v.localService !== true)) continue;
    const kind = naturalness(String(v.name ?? ''));
    const score = kind && kind * 2 + (tag(v.lang) === want ? 1 : 0);
    if (score > top) {
      best = v;
      top = score;
    }
  }
  return best;
}

interface Line {
  text: string;
  words: string[];
  /** Character offset of each word in the text. */
  starts: number[];
  handlers: SpeakHandlers;
  /** Index of the last word reported. */
  said: number;
  /** Time spent waiting for the microphone or for a voice that was busy. Counts against MIC_PATIENCE_MS. */
  waited: number;
  /** Which utterance speaks for the line. A late event from an earlier, refused one is ignored. */
  attempt: number;
  /** The words are being stepped on a clock. */
  pacing: boolean;
  /** They have been at some point, so word boundaries from the voice no longer count. */
  clocked: boolean;
  /** There is no voice to wait for: the clock also ends the line. */
  silent: boolean;
  /** Stretches the clock to the length of the audio a voice source sent. */
  scale: number;
  /** Stops what a voice source is fetching or playing. */
  stop: (() => void) | null;
  over: boolean;
  timers: Set<Timer>;
}

export function createSpeaker(opts: SpeakerOptions = {}): Speaker {
  const g = globalThis as Loose;
  const synth: Loose = opts.synth ?? g.speechSynthesis;
  const Utterance: Loose = opts.Utterance ?? g.SpeechSynthesisUtterance;
  const browserVoice = !!synth && typeof synth.speak === 'function' && typeof Utterance === 'function';
  const play = opts.play ?? (typeof g.AudioContext === 'function' ? playWebAudio : null);
  const supported = browserVoice || (!!opts.source && !!play);
  try {
    // Some browsers load their list of voices only once it has been asked for.
    if (browserVoice) synth.getVoices?.();
  } catch {
    // The default voice, then.
  }
  const rate = opts.rate && opts.rate > 0 ? opts.rate : 1;

  const queue: Line[] = [];
  let current: Line | null = null;

  function after(line: Line, ms: number, fn: () => void): Timer {
    const timer = setTimeout(() => {
      line.timers.delete(timer);
      if (!line.over) fn();
    }, ms);
    line.timers.add(timer);
    return timer;
  }

  function kill(line: Line): void {
    line.over = true;
    line.stop?.();
    line.stop = null;
    for (const timer of line.timers) clearTimeout(timer);
    line.timers.clear();
  }

  /** About 190 ms a word, a little more for long ones. */
  function wordMs(word: string): number {
    return (WORD_MS + Math.min(120, Math.max(0, word.length - 6) * 14)) / rate;
  }

  function word(line: Line, index: number): void {
    if (line.over || index <= line.said || index >= line.words.length) return;
    line.said = index;
    line.handlers.onWord?.(index);
  }

  function finish(line: Line): void {
    if (line.over) return;
    // The caption must end complete, even when the voice ended early or told us nothing.
    word(line, line.words.length - 1);
    kill(line);
    if (current === line) current = null;
    line.handlers.onEnd?.();
    pump();
  }

  function step(line: Line): void {
    const next = line.said + 1;
    if (next >= line.words.length) {
      line.pacing = false;
      if (line.silent) finish(line);
      return;
    }
    word(line, next);
    after(line, wordMs(line.words[next]!) * line.scale, () => step(line));
  }

  /** Step through the words on a clock, so the caption fills in when the voice gives no cues or there is no voice. */
  function pace(line: Line, silent: boolean): void {
    if (line.over) return;
    if (silent) line.silent = true;
    line.clocked = true;
    if (line.pacing) return;
    line.pacing = true;
    step(line);
  }

  /** The voice turned the line down as busy before saying a word. Try again shortly, within the same patience. */
  function retry(line: Line): void {
    for (const timer of line.timers) clearTimeout(timer);
    line.timers.clear();
    line.attempt++;
    const wait = Math.min(MIC_RETRY_MS, MIC_PATIENCE_MS - line.waited);
    line.waited += wait;
    after(line, wait, () => begin(line));
  }

  /** The browser's voice when no voice source says the line. */
  function plain(line: Line): void {
    if (browserVoice) utter(line);
    else pace(line, true);
  }

  async function fromSource(line: Line, source: VoiceSource, player: PlayAudio): Promise<void> {
    const ctl = new AbortController();
    line.stop = () => ctl.abort();
    const late = after(line, SOURCE_WAIT_MS, () => ctl.abort());
    let playing: Playing | null = null;
    try {
      // A source that ignores the signal must not hold the line up.
      const gone = new Promise<null>((done) => ctl.signal.addEventListener('abort', () => done(null), { once: true }));
      const audio = await Promise.race([source.speech(line.text, { lang: opts.lang, signal: ctl.signal }), gone]);
      if (audio && !line.over) playing = await player(audio);
    } catch {
      playing = null;
    }
    clearTimeout(late);
    line.timers.delete(late);
    if (line.over) {
      playing?.stop();
      return;
    }
    if (!playing) {
      line.stop = null;
      plain(line);
      return;
    }
    line.stop = playing.stop;
    const clock = line.words.reduce((sum, w) => sum + wordMs(w), 0);
    const ms = playing.duration * 1000;
    if (ms > 0 && clock > 0) line.scale = ms / clock;
    pace(line, false);
    after(line, ms + 1500, () => finish(line));
    await playing.ended;
    finish(line);
  }

  function voice(line: Line): void {
    let source: VoiceSource | null | undefined;
    try {
      source = opts.source?.();
    } catch {
      source = null;
    }
    if (source && play) void fromSource(line, source, play);
    else plain(line);
  }

  function utter(line: Line): void {
    let led = false;
    let wait: Timer | undefined;
    const attempt = ++line.attempt;
    const live = (): boolean => !line.over && line.attempt === attempt;
    // No word boundary within 400 ms of the start: this voice is not going to send any.
    const armPacing = (): void => {
      if (wait) { clearTimeout(wait); line.timers.delete(wait); }
      wait = after(line, BOUNDARY_WAIT_MS, () => { if (!led && live()) pace(line, false); });
    };
    try {
      const u: Loose = new Utterance(line.text);
      if (opts.lang) u.lang = opts.lang;
      u.rate = rate;
      const voices: Loose[] = synth.getVoices?.() ?? [];
      const pick = opts.voiceName
        ? voices.find((v: Loose) => v?.name === opts.voiceName)
        : bestVoice(voices, opts.lang || (typeof navigator === 'undefined' ? '' : navigator.language), opts.localOnly);
      if (pick) u.voice = pick;
      u.onstart = () => { if (live() && !led && !line.clocked) armPacing(); };
      u.onboundary = (e: Loose) => {
        if (!live() || line.clocked || (e?.name && e.name !== 'word')) return;
        led = true;
        const at = Number(e?.charIndex) || 0;
        let index = 0;
        while (index + 1 < line.starts.length && line.starts[index + 1]! <= at) index++;
        word(line, index);
      };
      u.onend = () => { if (live()) finish(line); };
      u.onerror = (e: Loose) => {
        if (!live()) return;
        // Just after the microphone lets go, some platforms refuse speech as busy for a moment.
        if (e?.error === 'audio-busy' && line.said < 0 && line.waited < MIC_PATIENCE_MS) { retry(line); return; }
        // Not allowed to speak, or the voice failed: the caption still has to fill in.
        pace(line, true);
      };
      armPacing();
      // Some engines never report the end of a line. Do not let one hold up the queue.
      after(line, line.words.reduce((sum, w) => sum + wordMs(w), 0) * 3 + 5000, () => {
        if (!live()) return;
        try {
          synth.cancel();
        } catch {
          // Nothing to silence.
        }
        finish(line);
      });
      synth.speak(u);
    } catch {
      pace(line, true);
    }
  }

  function begin(line: Line): void {
    if (!line.words.length) { finish(line); return; }
    let open = false;
    try {
      open = !!opts.isListening?.();
    } catch {
      open = false;
    }
    if (!open) { voice(line); return; }
    const left = MIC_PATIENCE_MS - line.waited;
    if (left <= 0) { pace(line, true); return; }
    const wait = Math.min(MIC_RETRY_MS, left);
    line.waited += wait;
    after(line, wait, () => begin(line));
  }

  function pump(): void {
    if (current || !queue.length) return;
    current = queue.shift()!;
    begin(current);
  }

  return {
    supported,
    get speaking() { return current !== null || queue.length > 0; },

    speak(text, handlers = {}) {
      if (!supported) return;
      const clean = String(text ?? '');
      const words: string[] = [];
      const starts: number[] = [];
      for (const m of clean.matchAll(/\S+/g)) { words.push(m[0]); starts.push(m.index ?? 0); }
      queue.push({ text: clean, words, starts, handlers, said: -1, waited: 0, attempt: 0, pacing: false, clocked: false, silent: false, scale: 1, stop: null, over: false, timers: new Set() });
      pump();
    },

    cancel() {
      if (!supported) return;
      if (current) kill(current);
      for (const line of queue) kill(line);
      queue.length = 0;
      current = null;
      try {
        synth.cancel();
      } catch {
        // Nothing was playing.
      }
    },
  };
}
