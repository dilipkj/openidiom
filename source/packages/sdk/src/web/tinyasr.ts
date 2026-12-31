import type { Reply, Request } from './tinyasr-worker';

export interface TinyASROptions {
  /** Same-origin URL of the language pack, next to the worker, audio worklet, WASM and Silero VAD. */
  model: string;
  /** Names the app expects people to say. Nothing is taken from the page automatically. */
  hints?: readonly string[];
}

interface Events {
  ready(): void;
  open(): void;
  result(final: string, partial: string, joined?: boolean): void;
  end(): void;
  error(code: 'not-allowed' | 'audio-capture' | 'tinyasr'): void;
}

interface Capture {
  id: number;
  ctx: AudioContext;
  stream?: MediaStream;
  node?: AudioWorkletNode;
}

/** Keep the model warm across holds, but never keep a microphone open between them. */
export class TinyASR {
  private model?: URL;
  private hints?: string;
  private worker?: Worker;
  private loadTimer?: ReturnType<typeof setTimeout>;
  private current?: Capture;
  private next = 0;

  constructor(opts: TinyASROptions, private lang: string, private events: Events) {
    if (!opts?.model || !globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia ||
        typeof AudioContext !== 'function' || typeof AudioWorkletNode !== 'function' ||
        typeof Worker !== 'function' || typeof WebAssembly === 'undefined') return;
    try {
      const model = new URL(opts.model, location.href);
      this.hints = opts.hints?.join(', ');
      if (model.origin === location.origin && /^https?:$/.test(model.protocol)) this.model = model;
    } catch {
      // An invalid model address must not enable the browser's own speech service.
    }
  }

  get supported(): boolean { return !!this.model; }

  private send(message: Request): void {
    this.worker?.postMessage(message, message.type === 'audio' ? [message.samples.buffer] : []);
  }

  load(): void {
    try {
      const worker = this.worker = new Worker(new URL('tinyasr-worker.js', this.model));
      this.loadTimer = setTimeout(() => this.events.error('tinyasr'), 120_000);
      worker.onerror = worker.onmessageerror = () => {
        if (worker === this.worker) this.events.error('tinyasr');
      };
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (worker !== this.worker) return;
        if (data.type === 'error') this.events.error('tinyasr');
        else if (data.type === 'ready') { clearTimeout(this.loadTimer); this.events.ready(); }
        else if (this.current && data.id === this.current.id) {
          if (data.type === 'result') this.events.result(data.final, data.partial, data.joined);
          else { this.current = undefined; this.events.end(); }
        }
      };
      this.send({ type: 'load', model: this.model!.href, lang: this.lang, hints: this.hints });
    } catch {
      this.events.error('tinyasr');
    }
  }

  async start(): Promise<void> {
    const id = ++this.next;
    try {
      const ctx = new AudioContext();
      const mic: Capture = this.current = { id, ctx };
      await ctx.audioWorklet.addModule(new URL('tinyasr-audio.js', this.model));
      if (this.current !== mic) return;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // The person may have let go while the permission prompt was up.
      if (this.current !== mic) { for (const t of stream.getTracks()) t.stop(); return; }
      mic.stream = stream;
      for (const t of stream.getTracks()) t.onended = () => {
        if (this.current === mic) this.events.error('audio-capture');
      };
      await ctx.resume();
      if (this.current !== mic) return;
      const node = mic.node = new AudioWorkletNode(ctx, 'openidiom-capture', {
        channelCount: 1, channelCountMode: 'explicit', numberOfOutputs: 0,
      });
      node.onprocessorerror = () => { if (this.current === mic) this.events.error('tinyasr'); };
      node.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
        if (this.current !== mic) return;
        if (data) this.send({ type: 'audio', id, samples: data });
        else {
          this.close(mic);
          this.send({ type: 'finish', id });
        }
      };
      this.send({ type: 'start', id });
      ctx.createMediaStreamSource(stream).connect(node);
      this.events.open();
    } catch (err) {
      if (id !== this.next) return;
      const name = err instanceof DOMException ? err.name : '';
      this.events.error(name === 'NotAllowedError' ? 'not-allowed' :
        name === 'NotFoundError' || name === 'NotReadableError' ? 'audio-capture' : 'tinyasr');
    }
  }

  stop(): void {
    const mic = this.current;
    if (!mic?.node) { this.abort(); this.events.end(); return; }
    // Release the hardware immediately, then drain the last (short) audio block in order.
    this.release(mic);
    mic.node.port.postMessage('finish');
  }

  private release(mic: Capture): void {
    for (const t of mic.stream?.getTracks() ?? []) {
      t.onended = null;
      t.stop();
    }
    mic.stream = undefined;
  }

  private close(mic: Capture): void {
    this.release(mic);
    mic.node?.port.close();
    mic.node?.disconnect();
    if (mic.ctx.state !== 'closed') void mic.ctx.close().catch(() => undefined);
  }

  abort(): void {
    const mic = this.current;
    if (!mic) return;
    this.current = undefined;
    this.next++;
    this.close(mic);
    if (mic.node) this.send({ type: 'abort', id: mic.id });
  }

  destroy(): void {
    clearTimeout(this.loadTimer);
    this.abort();
    this.worker?.terminate();
    this.worker = undefined;
  }
}
