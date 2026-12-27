/** The natural voice: the client of /v1/speak, the pick of a browser voice, and a line spoken by a source. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serverVoice } from '../src/providers/speech';
import type { VoiceSource } from '../src/providers/speech';
import { bestVoice, createSpeaker } from '../src/web/voice';

const INSTALL = 'install-test-0001-abcd';
const AUDIO = new Uint8Array([1, 2, 3]).buffer;
const signal = (): AbortSignal => new AbortController().signal;

describe('serverVoice', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  function server(answers: Record<string, (() => Response)[]>) {
    const calls: { path: string; auth: string | null; body: unknown }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      calls.push({ path, auth: new Headers(init.headers).get('authorization'), body: JSON.parse(String(init.body)) });
      const list = answers[path] ?? [];
      const next = list.length > 1 ? list.shift() : list[0];
      return next ? next() : new Response('', { status: 404 });
    });
    return calls;
  }
  const token = (t: string) => () => Response.json({ token: t });
  const status = (n: number) => () => new Response('', { status: n });
  const audio = () => new Response(AUDIO.slice(0));

  it('gets a token once and sends each line with it', async () => {
    const calls = server({ '/v1/register': [token('T1')], '/v1/speak': [audio] });
    const voice = serverVoice({ url: 'https://voice.example.test/', install: INSTALL });
    expect(voice.host).toBe('voice.example.test');
    expect((await voice.speech('One.', { lang: 'en', signal: signal() }))?.byteLength).toBe(3);
    await voice.speech('Two.', { signal: signal() });
    expect(calls.map((c) => [c.path, c.auth, c.body])).toEqual([
      ['/v1/register', null, { install: INSTALL }],
      ['/v1/speak', 'Bearer T1', { text: 'One.', lang: 'en' }],
      ['/v1/speak', 'Bearer T1', { text: 'Two.' }],
    ]);
  });

  it('renews a token the server no longer knows', async () => {
    const calls = server({ '/v1/register': [token('T1'), token('T2')], '/v1/speak': [status(401), audio] });
    expect(await serverVoice({ url: 'https://voice.example.test', install: INSTALL }).speech('One.', { signal: signal() })).not.toBeNull();
    expect(calls.at(-1)!.auth).toBe('Bearer T2');
  });

  it('stops asking a server that has no voice, or that failed twice in a row', async () => {
    for (const [code, tries] of [[503, 1], [404, 1], [429, 1], [502, 2]] as const) {
      const calls = server({ '/v1/speak': [status(code)] });
      const voice = serverVoice({ url: 'https://voice.example.test' });
      for (let i = 0; i < 4; i++) expect(await voice.speech('One.', { signal: signal() })).toBeNull();
      expect(calls.length, String(code)).toBe(tries);
    }
  });

  it('gives null when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('Failed to fetch')));
    expect(await serverVoice({ url: 'https://voice.example.test' }).speech('One.', { signal: signal() })).toBeNull();
  });
});

describe('bestVoice', () => {
  const voices = [
    { name: 'Samantha', lang: 'en-US', localService: true },
    { name: 'Google UK English Female', lang: 'en-GB', localService: false },
    { name: 'Google US English', lang: 'en_US', localService: false },
    { name: 'Ava (Enhanced)', lang: 'en-US', localService: true },
    { name: 'Amelie (Premium)', lang: 'fr-CA', localService: true },
  ];
  it('takes the most natural one in the language, nearest region first', () => {
    expect(bestVoice(voices, 'en-US')?.name).toBe('Ava (Enhanced)');
    expect(bestVoice(voices.slice(0, 3), 'en-US')?.name).toBe('Google US English');
    expect(bestVoice(voices, 'fr')?.name).toBe('Amelie (Premium)');
  });
  it('leaves the choice to the browser when nothing promises to be better, or it may only stay local', () => {
    expect(bestVoice(voices.slice(0, 1), 'en-US')).toBeNull();
    expect(bestVoice(voices.slice(0, 3), 'en-US', true)).toBeNull();
    expect(bestVoice(voices, 'ja')).toBeNull();
    expect(bestVoice(voices, '')).toBeNull();
  });
});

describe('createSpeaker with a voice source', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function rig(speech: VoiceSource['speech'], opts: { seconds?: number; mute?: boolean } = {}) {
    const spoken: string[] = [];
    let end = (): void => undefined;
    const stop = vi.fn();
    class Utterance { onend?: () => void; constructor(public text: string) {} }
    const synth = { speak: (u: Utterance) => { spoken.push(u.text); }, cancel: vi.fn(), getVoices: () => [] };
    const speaker = createSpeaker({
      synth, Utterance,
      source: () => ({ id: 'test', host: 'voice.example.test', speech }),
      play: async () => {
        if (opts.mute) throw new Error('not allowed');
        return { duration: opts.seconds ?? 2, ended: new Promise<void>((done) => { end = done; }), stop };
      },
    });
    const words: number[] = [];
    const onEnd = vi.fn();
    return { speaker, spoken, stop, words, onEnd, end: () => end(), handlers: { onWord: (i: number) => { words.push(i); }, onEnd } };
  }

  it('plays the audio, spreads the words over its length, and ends with it', async () => {
    const r = rig(async () => AUDIO, { seconds: 4 });
    r.speaker.speak('one two four five', r.handlers);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.words).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1100);
    expect(r.words).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(r.words).toEqual([0, 1, 2, 3]);
    expect(r.onEnd).not.toHaveBeenCalled();
    r.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.onEnd).toHaveBeenCalledTimes(1);
    expect(r.speaker.speaking).toBe(false);
    expect(r.spoken).toEqual([]);
  });

  it("falls back to the browser's voice when the source has nothing, fails, is slow, or may not play", async () => {
    const cases: [VoiceSource['speech'], boolean][] = [
      [async () => null, false],
      [async () => Promise.reject(new Error('no')), false],
      [() => new Promise(() => undefined), false],
      [async () => AUDIO, true],
    ];
    for (const [speech, mute] of cases) {
      const r = rig(speech, { mute });
      r.speaker.speak('hello there', r.handlers);
      await vi.advanceTimersByTimeAsync(3000);
      expect(r.spoken).toEqual(['hello there']);
      r.speaker.cancel();
    }
  });

  it('is silent at once on cancel, while fetching and while playing', async () => {
    let seen: AbortSignal | undefined;
    const slow = rig((_t, o) => { seen = o.signal; return new Promise(() => undefined); });
    slow.speaker.speak('hello', slow.handlers);
    slow.speaker.cancel();
    expect(seen!.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(slow.spoken).toEqual([]);

    const r = rig(async () => AUDIO);
    r.speaker.speak('hello', r.handlers);
    await vi.advanceTimersByTimeAsync(0);
    r.speaker.cancel();
    expect(r.stop).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9000);
    expect(r.onEnd).not.toHaveBeenCalled();
    expect(r.spoken).toEqual([]);
  });
});
