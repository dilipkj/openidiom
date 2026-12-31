/** One TinyASR v10 model per worker, one streaming session per press or hands-free turn. */
export type Request =
  | { type: 'load'; model: string; lang: string; hints?: string }
  | { type: 'start' | 'finish' | 'abort'; id: number }
  | { type: 'audio'; id: number; samples: Float32Array };

interface Word { text: string; join?: boolean }
type Event =
  | { type: 'commit'; words: Word[] }
  | { type: 'partial'; open: Word[]; tail: Word[] }
  | { type: 'eou' };

export type Reply =
  | { type: 'ready' }
  | { type: 'error' }
  | { type: 'result'; id: number; final: string; partial: string; joined?: boolean }
  | { type: 'end'; id: number };

interface TinyASR {
  memory: WebAssembly.Memory;
  tinyasr_version(): number;
  tinyasr_alloc(n: number): number;
  tinyasr_dealloc(p: number, n: number): void;
  tinyasr_load(model: number, size: number, vad: number, vadSize: number, err: number, len: number): number;
  tinyasr_lang_count(model: number): number;
  tinyasr_lang(model: number, i: number): number;
  tinyasr_clock(): number;
  tinyasr_session_new(model: number, lang: number, clock: number, beam: number, lowCpu: number, err: number, len: number): number;
  tinyasr_session_set_context(session: number, title: number, description: number, caption: number, score: number): void;
  tinyasr_session_push(session: number, pcm: number, n: number): number;
  tinyasr_session_finish(session: number): number;
  tinyasr_session_free(session: number): void;
}

let api: TinyASR;
let model = 0, lang = 0, hints = 0, session = 0, id = 0;
// Enough to keep names like Acme in the final pass. Higher scores can insert them into unrelated asks.
const HINT_SCORE = 3;
const decoder = new TextDecoder();
const send = (message: Reply): void => postMessage(message);

async function asset(url: string): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(url, { mode: 'same-origin', redirect: 'error' });
  if (!response.ok) throw new Error('Missing TinyASR file');
  const bytes = new Uint8Array(await response.arrayBuffer());
  // A server with Content-Encoding: gzip lets the browser do this part already.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Memory can grow on any call into WASM. Never keep a view across calls. */
function put(bytes: Uint8Array): number {
  const ptr = api.tinyasr_alloc(bytes.length);
  if (!ptr) throw new Error('TinyASR allocation failed');
  new Uint8Array(api.memory.buffer, ptr, bytes.length).set(bytes);
  return ptr;
}

function read(ptr: number): string {
  if (!ptr) throw new Error('Missing TinyASR result');
  const bytes = new Uint8Array(api.memory.buffer, ptr);
  return decoder.decode(bytes.subarray(0, bytes.indexOf(0)));
}

async function load(options: Extract<Request, { type: 'load' }>): Promise<void> {
  const [wasm, asr, vad] = await Promise.all([asset('tinyasr.wasm'), asset(options.model), asset('silero_vad.onnx.gz')]);
  const { instance } = await WebAssembly.instantiate(wasm, { env: { now: () => performance.now() / 1000 } });
  api = instance.exports as unknown as TinyASR;
  if (api.tinyasr_version() !== 10) throw new Error('Expected TinyASR v10');
  const a = put(asr), v = put(vad);
  model = api.tinyasr_load(a, asr.length, v, vad.length, 0, 0);
  api.tinyasr_dealloc(a, asr.length);
  api.tinyasr_dealloc(v, vad.length);
  if (!model) throw new Error('Invalid TinyASR model');

  // Use a code owned by the model, preferring the requested variant over the base language.
  const codes = new Map<string, number>();
  for (let i = 0; i < api.tinyasr_lang_count(model); i++) {
    const p = api.tinyasr_lang(model, i);
    codes.set(read(p).toLowerCase().replace('_', '-'), p);
  }
  const want = options.lang.toLowerCase().replace('_', '-');
  const parts = want.split('-');
  const base = parts[0]!;
  lang = codes.get(want) ?? codes.get(parts.slice(0, 2).join('-')) ?? codes.get(base) ?? 0;
  if (!lang) {
    // Some packs have only variants, e.g. zh-Hans and zh-Hant. Prefer the script for the region.
    const script = new Intl.Locale(want).maximize().script?.toLowerCase();
    const first = [...codes.keys()].find((code) => code.startsWith(base + '-'));
    lang = codes.get(`${base}-${script}`) ?? codes.get(first ?? '') ?? 0;
  }
  if (!lang) throw new Error('Language missing from TinyASR model');
  if (options.hints) hints = put(new TextEncoder().encode(options.hints + '\0'));
  send({ type: 'ready' });
}

function words(list: Word[]): string {
  return list.map((w, i) => (i && !w.join ? ' ' : '') + w.text).join('');
}

function result(ptr: number): void {
  const events: Event[] = JSON.parse(read(ptr));
  for (const event of events) {
    if (event.type !== 'commit' && event.type !== 'partial') continue;
    const list = event.type === 'commit' ? event.words : [...event.open, ...event.tail];
    const text = words(list);
    send({ type: 'result', id, joined: list[0]?.join, final: event.type === 'commit' ? text : '', partial: event.type === 'partial' ? text : '' });
  }
}

onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if (data.type === 'load') {
      await load(data);
    } else if (data.type === 'start') {
      id = data.id;
      session = api.tinyasr_session_new(model, lang, api.tinyasr_clock(), 0, 0, 0, 0);
      if (!session) throw new Error('Cannot start TinyASR');
      if (hints) api.tinyasr_session_set_context(session, hints, 0, 0, HINT_SCORE);
    } else if (session && data.id === id) {
      if (data.type === 'audio') {
        const pcm = data.samples;
        const p = put(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
        result(api.tinyasr_session_push(session, p, pcm.length));
        api.tinyasr_dealloc(p, pcm.byteLength);
      } else {
        if (data.type === 'finish') result(api.tinyasr_session_finish(session));
        api.tinyasr_session_free(session);
        session = 0;
        if (data.type === 'finish') send({ type: 'end', id });
      }
    }
  } catch {
    // The page terminates this worker and its WASM memory. A new press can retry.
    send({ type: 'error' });
  }
};
