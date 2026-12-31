import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createListener } from '../src/web/voice';
import type { Reply, Request } from '../src/web/tinyasr-worker';

class Model {
  static all: Model[] = [];
  sent: Request[] = [];
  terminate = vi.fn();
  onmessage?: (event: { data: Reply }) => void;
  constructor(readonly url: URL) { Model.all.push(this); }
  postMessage(message: Request): void { this.sent.push(message); }
  reply(data: Reply): void { this.onmessage?.({ data }); }
  result(id: number, final: string, partial = ''): void { this.reply({ type: 'result', id, final, partial }); }
}

class Audio {
  static all: Audio[] = [];
  constructor() { Audio.all.push(this); }
  audioWorklet = { addModule: vi.fn(async (_url: URL) => {}) };
  resume = vi.fn(async () => {});
  close = vi.fn(async () => {});
  createMediaStreamSource = () => ({ connect: vi.fn() });
}

class Capture {
  static all: Capture[] = [];
  constructor() { Capture.all.push(this); }
  port = {
    onmessage: (_event: { data: Float32Array | null }) => {},
    postMessage: vi.fn(),
    close: vi.fn(),
  };
  disconnect = vi.fn();
}

const track = () => ({ stop: vi.fn(), onended: null });
const mic = (t = track()) => ({ getTracks: () => [t] });
const getUserMedia = vi.fn(async () => mic());
const native = vi.fn();
const options = { lang: 'en-GB', tinyASR: { model: '/speech/en-ru-uk.tzf.gz' }, Recognition: native };

function listen() {
  const listener = createListener(options);
  const ask = vi.fn(), partial = vi.fn(), state = vi.fn(), trouble = vi.fn();
  listener.on('submit', ask);
  listener.on('partial', partial);
  listener.on('state', state);
  listener.on('trouble', trouble);
  return { listener, ask, partial, state, trouble };
}

beforeEach(() => {
  vi.useFakeTimers();
  Model.all = []; Audio.all = []; Capture.all = [];
  getUserMedia.mockClear();
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('location', new URL('https://app.example.test/page'));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('Worker', Model);
  vi.stubGlobal('AudioContext', Audio);
  vi.stubGlobal('AudioWorkletNode', Capture);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  expect(native).not.toHaveBeenCalled();
});

it('converts complete and partial worklet blocks to 16 kHz across device rates', async () => {
  const sent: (Float32Array | null)[] = [];
  const port = { postMessage: (data: Float32Array | null) => sent.push(data), onmessage: () => {} };
  type Processor = new () => { process(inputs: Float32Array[][]): boolean };
  let Worklet!: Processor;
  vi.stubGlobal('AudioWorkletProcessor', class { port = port; });
  vi.stubGlobal('registerProcessor', (_name: string, processor: Processor) => { Worklet = processor; });
  await import('../src/web/tinyasr-audio');
  for (const rate of [16_000, 44_100, 48_000]) {
    vi.stubGlobal('sampleRate', rate);
    sent.length = 0;
    const node = new Worklet();
    // 100 ms crosses many 128-frame render quanta and ends halfway through a 640-sample block.
    const input = new Float32Array(rate / 10).fill(0.25);
    input.fill(-0.5, input.length / 2);
    for (let i = 0; i < input.length; i += 128) node.process([[input.subarray(i, i + 128)]]);
    port.onmessage();
    expect(sent.map((block) => block?.length ?? null)).toEqual([640, 640, 320, null]);
    const output = sent.flatMap((block) => block ? [...block] : []);
    expect(output.slice(0, 800).every((n) => n === 0.25)).toBe(true);
    expect(output.slice(800).every((n) => n === -0.5)).toBe(true);
    expect(node.process([])).toBe(false);
  }
});

describe('TinyASR speech input', () => {
  it('waits for a press, loads once and never opens the mic for a released press', async () => {
    const { listener } = listen();
    expect(listener.supported).toBe(true);
    listener.setOnDevice(false);
    expect(listener.onDevice).toBe(true);
    expect(await listener.checkDevice()).toBe('needs-download');
    expect(Model.all).toHaveLength(0);
    listener.start('hold');
    expect(listener.device).toBe('downloading');
    const w = Model.all[0]!;
    expect(w.url.href).toBe('https://app.example.test/speech/tinyasr-worker.js');
    expect(w.sent).toEqual([{ type: 'load', model: 'https://app.example.test/speech/en-ru-uk.tzf.gz', lang: 'en-GB' }]);
    listener.stop();
    w.reply({ type: 'ready' });
    expect(listener.device).toBe('ready');
    expect(Audio.all).toHaveLength(0);
    expect(getUserMedia).not.toHaveBeenCalled();
    listener.start('hold');
    await vi.advanceTimersByTimeAsync(0);
    expect(Model.all).toHaveLength(1);
    expect(listener.listening).toBe(true);
    listener.destroy();
    expect(w.terminate).toHaveBeenCalledOnce();
    expect(Audio.all[0]!.close).toHaveBeenCalledOnce();
  });

  it('drains the last block and waits for the committed text, even after the Web Speech timeout', async () => {
    const { listener, ask, partial } = listen();
    const t = track();
    getUserMedia.mockResolvedValueOnce(mic(t));
    listener.start('hold');
    const w = Model.all[0]!;
    w.reply({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    w.result(1, 'Show me');
    w.result(1, '', 'the bill');
    expect(partial).toHaveBeenCalledWith('Show me the bill');
    listener.stop();
    expect(t.stop).toHaveBeenCalledOnce();
    const port = Capture.all[0]!.port;
    expect(port.postMessage).toHaveBeenCalledWith('finish');
    port.onmessage({ data: new Float32Array(20) });
    port.onmessage({ data: null });
    expect(w.sent.map((r) => r.type)).toEqual(['load', 'start', 'audio', 'finish']);
    await vi.advanceTimersByTimeAsync(800);
    expect(ask).not.toHaveBeenCalled();
    w.result(1, 'the billing page.');
    w.reply({ type: 'end', id: 1 });
    w.reply({ type: 'end', id: 1 });
    expect(ask).toHaveBeenCalledExactlyOnceWith('Show me the billing page.');
    expect(listener.listening).toBe(false);
    expect(t.stop).toHaveBeenCalledOnce();
  });

  it('cancels a pending final pass on a new hold and discards that hold on destroy', async () => {
    const { listener, ask, partial } = listen();
    listener.start('hold');
    const w = Model.all[0]!;
    w.reply({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    listener.stop();
    Capture.all[0]!.port.onmessage({ data: null });
    listener.start('hold');
    await vi.advanceTimersByTimeAsync(0);
    w.result(1, 'Yes');
    w.reply({ type: 'end', id: 1 });
    const next = w.sent.at(-1);
    if (next?.type !== 'start') throw new Error('Expected another hold');
    w.result(next.id, '', 'Open');
    expect(partial).toHaveBeenCalledExactlyOnceWith('Open');
    listener.destroy();
    w.result(next.id, 'Open deals.');
    w.reply({ type: 'end', id: next.id });
    listener.start('hold');
    await vi.runAllTimersAsync();
    expect(ask).not.toHaveBeenCalled();
    expect(listener.listening).toBe(false);
    expect(Model.all).toHaveLength(1);
  });

  it('discards a tentative yes, including one withdrawn by the final pass', async () => {
    const { listener, ask, trouble } = listen();
    listener.start('hold');
    const w = Model.all[0]!;
    w.reply({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    w.result(1, '', 'Yes');
    listener.stop();
    Capture.all[0]!.port.onmessage({ data: null });
    w.result(1, '');
    w.reply({ type: 'end', id: 1 });
    expect(ask).not.toHaveBeenCalled();
    expect(trouble).toHaveBeenCalledWith('unclear');
  });

  it('keeps hands-free turns separate and ignores a paused microphone', async () => {
    const { listener, ask } = listen();
    listener.start('handsfree');
    const w = Model.all[0]!;
    w.reply({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    w.result(1, 'Open deals.');
    vi.advanceTimersByTime(1100);
    w.result(1, '', 'yes');
    listener.pause();
    listener.resume();
    await vi.advanceTimersByTimeAsync(0);
    const started = w.sent.at(-1);
    if (started?.type !== 'start') throw new Error('Expected a fresh session');
    w.result(1, 'yes');
    w.reply({ type: 'end', id: 1 });
    w.result(started.id, 'Go back.');
    vi.advanceTimersByTime(1100);
    expect(ask.mock.calls).toEqual([['Open deals.'], ['Go back.']]);
    listener.destroy();
    expect(w.sent.map((r) => r.type)).toEqual(['load', 'start', 'abort', 'start', 'abort']);
  });

  it('stops a stream granted after release without sending a frame', async () => {
    const { listener, ask } = listen();
    const t = track();
    let allow!: (stream: ReturnType<typeof mic>) => void;
    getUserMedia.mockReturnValueOnce(new Promise((resolve) => { allow = resolve; }));
    listener.start('hold');
    const w = Model.all[0]!;
    w.reply({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    listener.stop();
    allow(mic(t));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.stop).toHaveBeenCalledOnce();
    expect(w.sent.map((r) => r.type)).toEqual(['load']);
    expect(ask).not.toHaveBeenCalled();
  });

  it('rejects outside models and never substitutes Web Speech on unsupported pages', () => {
    for (const model of ['https://elsewhere.test/test.tzf', 'data:text/plain,x', '']) {
      const listener = createListener({ ...options, tinyASR: { model } });
      expect(listener.supported).toBe(false);
      listener.start('hold');
    }
    vi.stubGlobal('AudioWorkletNode', undefined);
    const { listener, state } = listen();
    listener.start('hold');
    expect(state).toHaveBeenCalledWith('unsupported');
    expect(Model.all).toHaveLength(0);
  });

  it('retries a failed load locally and reports microphone permission separately', async () => {
    const { listener, state } = listen();
    listener.start('hold');
    Model.all[0]!.reply({ type: 'error' });
    expect(listener.device).toBe('unavailable');
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(Model.all[0]!.terminate).toHaveBeenCalledOnce();
    getUserMedia.mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'));
    listener.start('hold');
    Model.all[1]!.reply({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    expect(state).toHaveBeenCalledWith('denied');
    expect(listener.mode).toBeNull();
    expect(Audio.all[0]!.close).toHaveBeenCalledOnce();
    // A second refusal must also turn off the hands-free switch, even if the mic never opened.
    state.mockClear();
    getUserMedia.mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'));
    listener.start('handsfree');
    await vi.advanceTimersByTimeAsync(0);
    expect(state).toHaveBeenCalledWith('denied');
    expect(listener.mode).toBeNull();
    listener.destroy();
  });

  it('times out a stalled model and never opens a paused or superseded microphone', async () => {
    const { listener } = listen();
    listener.start('handsfree');
    const slow = Model.all[0]!;
    vi.advanceTimersByTime(120_000);
    expect(slow.terminate).toHaveBeenCalledOnce();
    expect(listener.device).toBe('unavailable');
    listener.start('handsfree');
    slow.reply({ type: 'ready' });
    expect(listener.device).toBe('downloading');
    listener.pause();
    Model.all[1]!.reply({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    expect(getUserMedia).not.toHaveBeenCalled();
    listener.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(getUserMedia).toHaveBeenCalledOnce();
    listener.destroy();
  });

  it('drops unfinished text when the worker stops answering', async () => {
    const { listener, ask } = listen();
    listener.start('hold');
    const w = Model.all[0]!;
    w.reply({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    w.result(1, 'Yes');
    listener.stop();
    vi.advanceTimersByTime(5000);
    expect(listener.device).toBe('unavailable');
    expect(w.terminate).toHaveBeenCalledOnce();
    expect(ask).not.toHaveBeenCalled();
  });
});
