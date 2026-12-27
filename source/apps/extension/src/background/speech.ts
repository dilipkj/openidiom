/**
 * Speech out through chrome.tts, from the service worker. Word events drive the caption in the pill.
 * When there is no voice, or speech fails, the caption paces itself, so nothing waits on audio.
 */

export interface SpeakOptions {
  voiceName?: string;
  rate?: number;
  lang?: string;
}

export interface SpeakHandlers {
  onStart?(): void;
  /** Index of the word now being said, counting words split on white space. */
  onWord?(index: number): void;
  /** The line is over. spoken is true when the voice said it to the end, false when it failed or was cut off. Called once. */
  onEnd?(spoken: boolean): void;
}

/** Character offset where each word starts. */
export function wordStarts(text: string): number[] {
  const starts: number[] = [];
  const re = /\S+/g;
  for (let m = re.exec(text); m; m = re.exec(text)) starts.push(m.index);
  return starts;
}

/** The word a chrome.tts charIndex points into. */
export function wordAt(starts: number[], charIndex: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((starts[mid] ?? 0) <= charIndex) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

let generation = 0;

/** Speaks one line after any line already queued. */
export function speak(text: string, opts: SpeakOptions, handlers: SpeakHandlers = {}): void {
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) {
    handlers.onEnd?.(false);
    return;
  }
  const mine = generation;
  const starts = wordStarts(line);
  let ended = false;
  const end = (spoken: boolean): void => {
    if (ended) return;
    ended = true;
    handlers.onEnd?.(spoken);
  };
  try {
    chrome.tts.speak(line, {
      enqueue: true,
      rate: opts.rate && opts.rate > 0 ? opts.rate : 1,
      ...(opts.voiceName ? { voiceName: opts.voiceName } : {}),
      ...(opts.lang ? { lang: opts.lang } : {}),
      desiredEventTypes: ['start', 'word', 'end', 'interrupted', 'cancelled', 'error'],
      onEvent: (e) => {
        if (mine !== generation && e.type !== 'end') return;
        switch (e.type) {
          case 'start':
            handlers.onStart?.();
            handlers.onWord?.(0);
            break;
          case 'word':
            if (typeof e.charIndex === 'number') handlers.onWord?.(wordAt(starts, e.charIndex));
            break;
          case 'end':
            end(true);
            break;
          case 'interrupted':
          case 'cancelled':
          case 'error':
            end(false);
            break;
        }
      },
    });
  } catch {
    end(false);
  }
}

/** Silences the voice and empties the queue. */
export function hush(): void {
  generation++;
  try {
    chrome.tts.stop();
  } catch {
    // Nothing was speaking.
  }
}

export async function voices(): Promise<{ name: string; lang: string }[]> {
  try {
    const list = await chrome.tts.getVoices();
    return list
      .filter((v) => typeof v.voiceName === 'string' && v.voiceName)
      .map((v) => ({ name: v.voiceName as string, lang: v.lang ?? '' }));
  } catch {
    return [];
  }
}
