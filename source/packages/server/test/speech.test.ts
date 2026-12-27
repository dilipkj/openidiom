/** The voice route: who may use it, what it accepts, its caps, and that the voice key stays inside. */
import { describe, expect, it, vi } from 'vitest';
import { createAllowance, createOpenIdiomHandler, elevenLabs, memoryStore } from '../src/index';
import type { AllowanceOptions, SpeechEngine } from '../src/index';
import { INSTALL, IP, OTHER_INSTALL, request, SECRET, START } from './helpers';

const LINE = { text: 'The Team plan is 12 dollars.', lang: 'en-US' };
const KEY = 'made-up-voice-key';
const VOICE = 'MadeUpVoice0001';

function engine(over: Partial<SpeechEngine> = {}): SpeechEngine & { said: { text: string; lang?: string }[] } {
  const said: { text: string; lang?: string }[] = [];
  return {
    said,
    async speak(text, { lang }) {
      said.push({ text, lang });
      return { body: new Response('AUDIO').body!, type: 'audio/mpeg' };
    },
    micros: (chars) => chars * 40,
    ...over,
  };
}

function setup(speech: SpeechEngine | undefined, extra: Partial<AllowanceOptions> = {}, usd?: number) {
  const store = memoryStore();
  const allowance = createAllowance({ secret: SECRET, store, now: () => START, ...extra });
  const handle = createOpenIdiomHandler({ allowance, allowedOrigins: ['*'], speech, speechUsdPerDay: usd, now: () => START });
  const say = async (body: unknown = LINE, install: string | null = INSTALL, ip = IP) =>
    handle(request('/v1/speak', body, { token: install ? (await allowance.register(install))! : undefined, origin: 'https://some.example.test' }), { ip });
  return { store, allowance, handle, say };
}

describe('/v1/speak', () => {
  it('sends back the audio of a line, readable from another origin', async () => {
    const voice = engine();
    const { say, handle } = setup(voice);
    const res = await say();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(res.headers.get('access-control-allow-origin')).toBe('https://some.example.test');
    expect(await res.text()).toBe('AUDIO');
    expect(voice.said).toEqual([LINE]);
    expect(await (await handle(request('/healthz'))).json()).toEqual({ ok: true, voice: true });
  });

  it('says voice_off without a voice, and leaves it out of the health answer', async () => {
    const { say, handle } = setup(undefined);
    const res = await say();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('voice_off');
    expect(await (await handle(request('/healthz'))).json()).toEqual({ ok: true });
  });

  it('needs a valid token where the free allowance is on', async () => {
    const voice = engine();
    const { say, handle } = setup(voice);
    expect((await say(LINE, null)).status).toBe(401);
    expect((await handle(request('/v1/speak', LINE, { token: `openidiom1.${INSTALL}.AAAAAAAAAAAAAAAAAAAAAAAA` }))).status).toBe(401);
    expect(voice.said).toEqual([]);
  });

  it('refuses anything that is not one short line', async () => {
    const voice = engine();
    const { say, handle } = setup(voice);
    for (const body of [{}, { text: '' }, { text: '   ' }, { text: 7 }, { text: 'a'.repeat(301) }, null, 'not json']) {
      expect((await say(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await say({ text: 'a'.repeat(9000) })).status).toBe(413);
    expect((await handle(request('/v1/speak'))).status).toBe(405);
    await say({ text: 'Hello.', lang: '"><script>' });
    expect(voice.said).toEqual([{ text: 'Hello.', lang: undefined }]);
  });

  it('allows three lines for each ask a day, per install and per network', async () => {
    const { say } = setup(engine(), { perInstall: 1, perIp: 1 });
    for (let i = 0; i < 3; i++) expect((await say()).status).toBe(200);
    expect((await say()).status).toBe(429);
    expect((await say(LINE, OTHER_INSTALL)).status).toBe(429);
    expect((await say(LINE, OTHER_INSTALL, '198.51.100.9')).status).toBe(200);
  });

  it('has a spending cap of its own that leaves the answers alone', async () => {
    const { say, allowance } = setup(engine({ micros: () => 600_000 }), {}, 1);
    expect((await say()).status).toBe(200);
    expect((await say()).status).toBe(200);
    expect((await say()).status).toBe(429);
    expect((await allowance.peek(INSTALL, IP)).remaining).toBe(20);
  });

  it('gives a plain error when the voice service fails, and does not charge for it', async () => {
    const { say, store } = setup(engine({ speak: async () => Promise.reject(new Error(`bad key ${KEY}`)) }));
    const res = await say();
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain(KEY);
    expect(await store.get('2026-12-18:voice-usd')).toBe(0);
  });
});

describe('elevenLabs', () => {
  it('asks for the voice and model it was given, with the key in a header only', async () => {
    const call = vi.fn<typeof fetch>(async () => new Response('AUDIO'));
    const out = await elevenLabs({ apiKey: KEY, voice: VOICE, fetch: call }).speak('Hi.', { lang: 'en-US' });
    expect(out.type).toBe('audio/mpeg');
    const [url, init] = call.mock.calls[0]!;
    expect(String(url)).toBe(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}/stream?output_format=mp3_44100_128`);
    expect(new Headers(init!.headers).get('xi-api-key')).toBe(KEY);
    expect(JSON.parse(String(init!.body))).toEqual({ text: 'Hi.', model_id: 'eleven_flash_v2_5', language_code: 'en' });
  });

  it('keeps vendor text out of its error and prices a line', async () => {
    const bad = elevenLabs({ apiKey: KEY, voice: VOICE, fetch: async () => new Response(`no ${KEY}`, { status: 401 }) });
    await expect(bad.speak('Hi.', {})).rejects.toThrow('The voice service answered 401.');
    expect(bad.micros(1000)).toBe(40_000);
    expect(() => elevenLabs({ apiKey: KEY, voice: '../x' })).toThrow(/voice id/);
  });
});
