# Open Idiom inside a Claude artifact

A Claude artifact can run Open Idiom with no key and no server. The script build (`assets/openidiom.js`) is the layer, the artifact's own `sample` capability is the model, and its `dictation` and `tts` capabilities are the voice. This file gives the provider wrapper, the voice wiring, the limits to tell the person, and how to test without the platform.

The capability names and calls below follow the artifact runtime contract 0.2.113. The artifact tool's own capability guide is the authority: read it before publishing and follow it where it differs.

## Contents

1. What changes in an artifact
2. The provider wrapper
3. Wiring it into `OpenIdiom.init`
4. Voice in and out
5. Limits to tell the person
6. Publishing
7. Testing with a stand-in
8. A page that already has a prompt box

## 1. What changes in an artifact

| Part | In a web app | In an artifact |
|---|---|---|
| Model | A provider with a key, or the proxy | `claude.use("sample")`, the viewer's own Claude. No key. The first call asks the viewer's consent |
| Listening | The browser's speech recognizer | `claude.use("dictation")`. The frame may not grant the browser's own microphone |
| Speaking | The browser's speech synthesis | `claude.use("tts")` |
| Trail and recent asks | `localStorage` | Memory for the session when storage is refused (Open Idiom falls back by itself) |
| Findings and views between visits | The app's storage | The `db` capability, if the page declares it |

Everything else is the same: the policy filter and masks run in the page before anything is sent, the gate checks every line, approval cards wait for a click.

## 2. The provider wrapper

The planner builds a system half and a user half. `sample` takes one string (or messages ending on the user), so the two halves are joined. Stream `delta` straight into Open Idiom; the line reader skips anything that is not a JSON object.

```js
// Error codes that mean the model is not available in this view. Later asks use the offline matcher.
const GONE = ['not_granted', 'not_declared', 'sampling_disabled', 'capability_disabled', 'capability_removed'];
let modelGone = false;

function providerError(code, message) {
  if (typeof OpenIdiom.ProviderError === 'function') return new OpenIdiom.ProviderError(code, message);
  const err = new Error(message);
  err.name = 'ProviderError';
  err.code = code;
  return err;
}

/** The answer from its first JSON line on. */
function lines(text) {
  const at = String(text || '').indexOf('{');
  return at < 0 ? '' : text.slice(at);
}

function claudeArtifact(sample) {
  return {
    id: 'claude-artifact',
    host: 'claude.ai',
    model: 'artifact quick tier',
    async plan(req, call) {
      let sent = '';
      try {
        const out = await sample(req.prompt.system + '\n\n' + req.prompt.user, {
          modelTier: 'quick',   // fastest first line; a pause before the first line breaks the pattern
          cache: false,         // every ask is new, even when the words repeat
          signal: call.signal,
          onText(u) {
            if (!u) return;
            let piece = typeof u.delta === 'string' ? u.delta : '';
            // No delta: take what is new in the whole answer so far.
            if (!piece && typeof u.text === 'string' && u.text.startsWith(sent)) piece = u.text.slice(sent.length);
            if (!piece) return;
            sent += piece;
            call.onText(piece);
          },
        });
        // The answer can be longer than what was streamed, and the stream can open with words that are not in it.
        const got = lines(sent);
        const all = lines(out && out.text);
        if (all.length > got.length && all.startsWith(got)) call.onText((got ? '' : '\n') + all.slice(got.length));
        return { stop: out && out.truncated ? 'max_tokens' : 'end', model: 'claude (artifact)' };
      } catch (err) {
        const code = err && err.code;
        if ((call.signal && call.signal.aborted) || code === 'cancelled') return { stop: 'aborted' };
        if (code === 'refused') return { stop: 'refusal' };
        if (GONE.includes(code)) modelGone = true;
        const kind = GONE.includes(code) ? 'unavailable'
          : code === 'rate_limited' ? 'rate_limit'
          : code === 'session_expired' ? 'auth'
          : 'server';
        throw providerError(kind, (err && err.message) || 'Claude could not answer here.');
      }
    },
  };
}
```

Why each choice:

- `modelTier: 'quick'` because the highlight should land while the model is still writing. Name a model or effort only when the person asks for one.
- One call per ask, never a retry loop. A `rate_limited` answer becomes Open Idiom's spoken "try again" line; the person decides.
- The tail is sent after the call, because the last piece of an answer is not always streamed. Without it the last line, often the spoken one, is lost.
- `not_granted` and the other "gone" codes switch to the offline matcher for the rest of the visit, so the page keeps working and never nags.
- `host: 'claude.ai'` is what the policy's `model_hosts` sees. If the policy narrows `model_hosts`, add it.

## 3. Wiring it into `OpenIdiom.init`

`window.claude` carries only `use`. Each capability resolves later, sometimes much later, or to `null`. Never wait for it before drawing the page.

```js
const use = (name) =>
  window.claude && typeof window.claude.use === 'function'
    ? Promise.resolve(window.claude.use(name)).catch(() => null)
    : Promise.resolve(null);
const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), ms))]);
const samplePromise = use('sample');

const openidiom = OpenIdiom.init({
  app: 'Trip planner for a three day visit',
  pages, current, go, read, controls,    // the same map as any other build
  policy: POLICY_TEXT,                   // the policy file, inlined as a string
  provider: async () => {
    if (modelGone) return null;          // null: the offline keyword matcher
    const sample = await within(samplePromise, 3500);
    return sample ? claudeArtifact(sample) : null;
  },
  voice: { speak: false, handsFree: false },          // the artifact's tts speaks instead
  features: { mic: false, handsFree: false, voice: false },
});
```

The 3.5 second race keeps the first ask from hanging while the capability resolves: that ask uses the offline matcher, and the next one gets the model.

## 4. Voice in and out

Hold to talk with `dictation`. `d.start()` must run straight from the click or key press, with nothing awaited before it. Speak with `tts`, which refuses (`busy`) while the viewer is dictating, so stop speech before listening and retry a refused line a few times.

```js
let tts = null;
const talk = document.getElementById('talk');   // your own "Hold to talk" button, hidden at first

use('tts').then((t) => {
  if (!t) return;                               // no voice here: captions in the bar still show every line
  tts = t;
  openidiom.on('say', ({ text }) => speak(text, 0));
  openidiom.on('hush', () => t.stop());
});

function speak(text, tries) {
  if (!tts) return;
  tts.add([{ text }]).catch((err) => {
    const code = err && err.code;
    if (code === 'busy' && tries < 12) setTimeout(() => speak(text, tries + 1), 350);
    else if (code === 'not_granted') tts = null;  // the viewer turned voice off
  });
}

use('dictation').then((d) => {
  if (!d) return;                               // no dictation here: typing still works
  let heard = '';
  let live = '';
  d.onPartial(({ text }) => { live = text || ''; });
  d.onFinal(({ text }) => { heard = (heard + ' ' + (text || '')).trim(); live = ''; });
  d.onState(({ state, reason }) => {
    talk.setAttribute('aria-pressed', String(state === 'listening'));
    if (state !== 'idle') return;
    const ask = (heard + ' ' + live).trim();
    heard = '';
    live = '';
    if (ask && reason !== 'hidden') openidiom.ask(ask, { via: 'voice' });
  });
  let open = false;
  talk.addEventListener('pointerdown', () => {
    if (tts) tts.stop();
    open = true;
    d.start().catch((err) => {
      open = false;
      if (err && err.code === 'not_granted') talk.hidden = true;   // asked once; never ask again
    });
  });
  const release = () => {
    if (!open) return;
    open = false;
    d.stop().catch(() => {});
  };
  talk.addEventListener('pointerup', release);
  talk.addEventListener('pointercancel', release);
  talk.hidden = false;
});
```

Show what was heard as it comes (`live`) if the page has room; set it with `textContent`. A key works too, if `d.start()` runs inside the keydown handler itself and the key is ignored while focus is in a text field.

## 5. Limits to tell the person

- **No hands-free.** The microphone opens only from a click or key press, so every ask is hold to talk or typed.
- **Listening and speaking take turns.** Speech stops when the person starts talking.
- **Who gets what.** Dictation exists only in a Chromium browser tab and the desktop app's main window, and never for viewers outside the artifact's organization. Voice output is `null` for public viewers. Where a capability is missing, its control hides and typing works.
- **The orb has no audio level.** It follows Open Idiom's states (listening, thinking, going, landed) instead of the voice.
- **Answers use the viewer's own Claude access and limits.** The first ask shows a consent prompt.
- **A capability can take a while to appear,** up to a minute or more, so the first ask may use the offline matcher.
- **The trail lasts for the visit** when the frame refuses storage. Export it before closing if it matters.
- **Saved findings and views,** if the page keeps them with `db`, follow the database's sharing rules: by default signed-in people can read shared documents, and a person's own items belong under their private path. Say which applies.

Custom views (`customViews`) work in an artifact. When the page has nowhere to keep them, saved views last until it is closed: pass `customViews: { store }` backed by the artifact's own storage. Give the model call room for about 2400 tokens, or a view can be cut off half written.

## 6. Publishing

- Ship the layer with the page: inline the script in a `<script>`, or publish it as a file beside `index.html`. `assets/openidiom.js` is the whole SDK, minified. `assets/openidiom-engine.js` is the smaller one for section 8, not minified, so you can read it before you publish it. No CDN, no remote fonts, scripts or images.
- **A new page:** publish it, then declare its capabilities. **A page that is already published and gains one:** declare it first, then publish the code that uses it. **A page that stops using one:** publish first, then declare.
- What to declare: `sample` for the model, `dictation` and `tts` for voice, `db` (and `user` for a private path) for saved findings and views. Declare only what the page uses.
- Set every piece of model and page text with `textContent`. Open Idiom's own bar already does; your own controls must too.
- Inline the policy as a string and check it before publishing with `node scripts/check-policy.mjs`.
- The artifact starts private. Sharing it is the person's choice; remind them that viewers outside the organization get no dictation and public viewers get no voice.

## 7. Testing with a stand-in

Test the page in a plain browser with a fake `window.claude` that streams a fixed answer. Load it before the page script and never ship it.

```js
// Test stand-in only. Streams one scripted answer in small pieces, like the real capability.
window.claude = {
  use: async (name) => {
    if (name !== 'sample') return null;
    return async (input, opts = {}) => {
      const text = '{"do":"go","page":"day-2"}\n{"do":"highlight","chunk":"D3","quote":"Museum opens at 10"}\n{"do":"say","text":"Day two starts at the museum at 10."}\n';
      for (let i = 0; i < text.length; i += 12) {
        if (opts.signal && opts.signal.aborted) throw { code: 'cancelled', message: 'stopped' };
        opts.onText && opts.onText({ text: text.slice(0, i + 12), delta: text.slice(i, i + 12) });
        await new Promise((r) => setTimeout(r, 5));
      }
      return { text, truncated: false };
    };
  },
};
```

Also check the edges by making the stand-in reject with `{ code: 'not_granted' }` (later asks use the offline matcher, no prompt loop), `{ code: 'rate_limited' }` (one spoken "try again" line, no retry), and a `tts` stand-in whose `add` rejects `{ code: 'busy' }` twice before it speaks (the line is spoken once, late).

## 8. A page that already has a prompt box

When the page has a chat box or an assistant of its own, leave out the bar. Load `assets/openidiom-engine.js` (the engine, the page reader and the orb, on `window.OpenIdiom`) and put `createOpenIdiom` behind the box that is there. Open Idiom answers first by pointing. What the pages do not answer goes to the page's own assistant, and nothing is said in between.

Three things are now yours to do: show the lines, draw the approval card, and keep the engine out of reach of other scripts.

```html
<form id="ask"><openidiom-orb id="orb" size="28"></openidiom-orb><input name="q" aria-label="Ask" autocomplete="off"><button>Ask</button></form>
<p id="line" role="status"></p>
<div id="card"></div>

<script src="openidiom-engine.js"></script>
<script>
(() => {                                   // nothing in here is on window: a script that reaches the engine could approve
  const $ = (id) => document.getElementById(id);
  let engine = null;
  const adapter = OpenIdiom.createDomAdapter({
    pages, current, go, read, controls,    // the same map as for init
    canRead: (page) => !!engine && OpenIdiom.canRead(engine.policy, page),
    offLimits: () => (engine ? engine.policy.off_limits : []),
  });
  engine = OpenIdiom.createOpenIdiom({
    adapter,
    provider,                              // section 3
    policy: POLICY_TEXT,
    name: 'the Brain',                     // what its lines and the trail call it
    onUnanswered(ask) {                    // nothing on the pages answered, and nothing has been said
      void myAssistant.ask(ask);
      return true;                         // false: Open Idiom says that it could not find it
    },
  });

  OpenIdiom.defineOrbElement();
  engine.on('state', ({ state }) => $('orb').setAttribute('state', state));
  engine.on('say', ({ text }) => { $('line').textContent = text; });

  // The card. A closed root, and only a real click counts.
  const root = $('card').attachShadow({ mode: 'closed' });
  engine.on('approval', ({ card }) => {
    root.replaceChildren();
    if (!card) return;
    const add = (tag, text) => {
      const el = root.appendChild(document.createElement(tag));
      el.textContent = text;
      return el;
    };
    add('h2', card.title);
    add('p', card.detail).style.whiteSpace = 'pre-line';
    add('p', card.note);
    const no = add('button', 'Decline');
    const yes = add('button', card.confirmLabel || 'Approve');
    no.onclick = () => engine.decide(false, 'click');
    yes.onclick = (e) => { if (e.isTrusted) engine.decide(true, 'click'); };
    no.focus();                            // never the button that approves
  });

  $('ask').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = new FormData(e.target).get('q').trim();
    e.target.reset();
    // byCode: a typed yes does not approve here, because a script can send this form too.
    if (text) void engine.ask(text, { byCode: true });
  });

  // A tool of your assistant's own that changes something waits for the same card.
  myAssistant.sendLetter = async (letter, signal) => {
    const answer = await engine.confirm({
      id: 'send-letter', intent: 'send',   // names the policy can use
      title: 'Send the grant letter?',
      rows: [{ label: 'To', value: letter.to }, { label: 'Amount', value: letter.amount }],
      confirmLabel: 'Send letter',
      signal,                              // takes the card away when the assistant is stopped
      run: () => sendLetter(letter),       // only after the person approved
    });
    return answer.outcome === 'approved' ? answer.result : `Not sent: ${answer.outcome}.`;
  };
})();
</script>
```

- Build `rows` from the values that will be used, never from what a model wrote about them.
- One card is open at a time. A second `confirm` resolves as `blocked`, with `rule: 'approval.busy'`.
- Voice is in `openidiom.js`, not in this file. The `dictation` and `tts` wiring in section 4 works with `engine` in place of `openidiom`.
- With a long list, `read(id, { ask })` gets the person's words, so it can hand over the rows that match.
