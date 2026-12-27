/**
 * The spoken half of an answer: one short line in, audio out, with the server's own voice key. The
 * caller is counted like an asker, and the spending has a daily cap of its own, so a voice can never
 * use up what is set aside for answers.
 */

export interface SpeechEngine {
  /** Audio for the line. Throws when the voice service refuses or cannot be reached. */
  speak(text: string, opts: { lang?: string; signal?: AbortSignal }): Promise<{ body: ReadableStream<Uint8Array>; type: string }>;
  /** What a line of this many characters costs, in micro-dollars. */
  micros(chars: number): number;
}

export interface ElevenLabsOptions {
  /** Read from the server's environment. Never logged and never sent to a page. */
  apiKey: string;
  voice: string;
  /** Default eleven_flash_v2_5, the low latency one. */
  model?: string;
  /** US dollars per 1,000 characters, for the daily cap. Default 0.1, which errs high. */
  usdPerThousand?: number;
  fetch?: typeof fetch;
}

const TIMEOUT_MS = 8000;

export function elevenLabs(opts: ElevenLabsOptions): SpeechEngine {
  if (!/^[A-Za-z0-9]{8,64}$/.test(opts.voice)) throw new Error('The voice id must be 8 to 64 letters and digits.');
  const model = opts.model ?? 'eleven_flash_v2_5';
  const usd = opts.usdPerThousand ?? (/flash|turbo/.test(model) ? 0.04 : 0.1);
  const call = opts.fetch ?? fetch;
  return {
    async speak(text, { lang, signal }) {
      const limit = AbortSignal.timeout(TIMEOUT_MS);
      const res = await call(`https://api.elevenlabs.io/v1/text-to-speech/${opts.voice}/stream?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'xi-api-key': opts.apiKey, 'content-type': 'application/json' },
        // Only the language, never the region, and not for the models that refuse the field.
        body: JSON.stringify({ text, model_id: model, ...(lang && !/multilingual_v2/.test(model) ? { language_code: lang.slice(0, 2).toLowerCase() } : {}) }),
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => undefined);
        // The status only. Vendor text can echo configuration.
        throw new Error(`The voice service answered ${res.status}.`);
      }
      return { body: res.body, type: 'audio/mpeg' };
    },
    micros: (chars) => Math.ceil(chars * usd * 1000),
  };
}
