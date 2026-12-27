/**
 * The options page: model, governance, audit, voice and theme. Keys go to the worker and are never
 * read back; the page only learns whether one is saved and its last four characters.
 */
import type { Policy } from '../../../../packages/sdk/src/types';
import { THEMES } from '../../../../packages/sdk/src/web/tokens';
import type { PanelPush } from '../background/panel';
import { byId, el, saveText, today } from '../shared/dom';
import { plural, whereText } from '../shared/format';
import { builtInPolicy, editPolicy, readManagedPolicy, readPersonPolicy } from '../shared/policy';
import { call } from '../shared/requests';
import type { KeyProvider, ModelKind, OptionsSection, SettingsView } from '../shared/types';
import { ANTHROPIC_ORIGIN, GEMINI_ORIGIN, OPTIONS_SECTIONS } from '../shared/types';

let view: SettingsView | null = null;
let policyDirty = false;

const MASKS = ['email', 'phone', 'card', 'ssn', 'secret'];

function originOf(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : '';
  } catch {
    return '';
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

function say(id: string, text: string, kind: '' | 'ok' | 'warn' = ''): void {
  const out = byId(id);
  out.textContent = text;
  out.style.color = kind === 'ok' ? 'var(--ok)' : kind === 'warn' ? 'var(--warn)' : '';
}

/** Asks Chrome for one origin. Call it straight from a click, before anything is awaited. */
function askForOrigin(origin: string): Promise<boolean> {
  if (!origin) return Promise.resolve(false);
  return chrome.permissions.request({ origins: [`${origin}/*`] }).catch(() => false);
}

/** The policy in force, as the page can work it out from what the worker sent. */
function inForce(v: SettingsView): Policy {
  if (v.policy.locked) {
    const managed = readManagedPolicy(v.policy.text);
    return managed && managed.ok ? managed.policy : { ...builtInPolicy(), enabled: false };
  }
  const mine = readPersonPolicy(v.settings.policyText);
  return mine.ok ? mine.policy : builtInPolicy();
}

async function load(): Promise<void> {
  view = await call('settings.get', {});
  render();
}

async function save(patch: Parameters<typeof call<'settings.save'>>[1]['patch']): Promise<{ ok: boolean; errors?: string[] }> {
  const r = await call('settings.save', { patch }).catch((err: unknown) => ({ ok: false, errors: [err instanceof Error ? err.message : 'Saving failed.'] }));
  if (r.ok && 'view' in r && r.view) {
    view = r.view;
    render();
  }
  return r;
}

/* ------------------------------------------------------------------ */
/* Render                                                              */
/* ------------------------------------------------------------------ */

function render(): void {
  if (!view) return;
  const v = view;
  byId('version').textContent = `Version ${v.version}`;
  renderModel(v);
  renderGovernance(v);
  renderAudit(v);
  renderVoice(v);
  renderTheme(v);
  byId('shortcuts').textContent = `Ask on a page: ${v.shortcuts.invoke || 'no shortcut set'}. Open the side panel: ${v.shortcuts.panel || 'no shortcut set'}.`;
}

function renderModel(v: SettingsView): void {
  const s = v.settings;
  const hasAllowance = !!v.allowance.url;

  const welcome = byId('welcome');
  welcome.hidden = s.chosen;
  byId('welcome-text').textContent = hasAllowance
    ? 'Pick a model to start. The free allowance gives you a few asks a day with nothing to set up. Your choice decides where page text goes.'
    : 'Pick a model to start. The free allowance is not live yet, so for now use your own key, the model on this computer, or no model. Your choice decides where page text goes.';

  const status = byId('model-status');
  const m = v.model;
  const line = m.kind === 'none' && !m.ready ? `${m.label}. Pick one below.` : `${m.label}. ${whereText(m)}${!m.ready && m.missing ? ` ${m.missing}` : ''}`;
  status.replaceChildren(
    el('span', { class: `tag ${m.ready ? 'ok' : 'warn'}`, text: m.ready ? 'Ready' : 'Not ready' }),
    el('span', { text: line }),
  );

  for (const choice of document.querySelectorAll<HTMLElement>('.choice')) {
    const kind = choice.dataset.kind as ModelKind;
    const radio = choice.querySelector<HTMLInputElement>('input[type=radio]')!;
    // The untouched default is not shown as a pick, so the person sees that nothing is chosen yet.
    radio.checked = s.model.kind === kind && (s.chosen || kind !== 'none');
    choice.classList.toggle('on', radio.checked);
    if (kind === 'allowance') {
      radio.disabled = !hasAllowance && s.model.kind !== 'allowance';
      choice.classList.toggle('unavailable', !hasAllowance);
    }
  }

  byId('allowance-text').textContent = hasAllowance
    ? `A few free asks a day through the Open Idiom allowance server at ${hostOf(v.allowance.url)}. Your question and the page text Open Idiom may read go there, and on to the model it uses.`
    : 'The free allowance is not live yet. Pick one of the other choices for now.';
  byId('allowance-row').hidden = !hasAllowance;
  const meter = byId('allowance-meter');
  meter.textContent = v.allowance.meter ?? '';
  meter.hidden = !v.allowance.meter;

  for (const p of ['anthropic', 'openai', 'gemini'] as KeyProvider[]) {
    const k = v.keys[p];
    byId(`keyhint-${p}`).textContent = k.set ? `A key is saved${k.hint ? `, ending in ${k.hint}` : ''}.` : p === 'openai' ? 'No key saved for this address.' : 'No key saved.';
  }
  setValue('model-anthropic', s.model.anthropicModel);
  setValue('base-openai', s.model.openaiBaseURL);
  setValue('model-openai', s.model.openaiModel);
  setValue('model-gemini', s.model.geminiModel);
  byId('host-openai').textContent = hostOf(s.model.openaiBaseURL) || 'the base URL above';
  setValue('allowance-url', s.model.allowanceUrl);
  byId('allowance-url-hint').textContent = v.allowance.fromBuild
    ? `Leave empty to use the one this build points at: ${v.allowance.fromBuild}`
    : 'This build has no allowance server. Leave this empty unless you run one.';
}

function setValue(id: string, value: string): void {
  const input = byId<HTMLInputElement | HTMLTextAreaElement>(id);
  if (document.activeElement !== input) input.value = value;
}

function renderGovernance(v: SettingsView): void {
  const locked = v.policy.locked;
  const p = inForce(v);
  byId('locked').hidden = !locked;

  const notes = byId('policy-notes');
  notes.replaceChildren(
    ...v.policy.errors.map((e) => el('p', { class: 'note warn', text: e })),
    ...v.policy.notes.map((n) => el('p', { class: 'note', text: n })),
  );

  const enabled = byId<HTMLInputElement>('enabled');
  enabled.checked = v.policy.enabled;
  enabled.disabled = locked;

  const list = byId('allowed-list');
  const allowed = v.settings.alwaysAllow;
  list.replaceChildren(
    ...(allowed.length
      ? allowed.map((origin) => {
          const remove = el('button', { class: 'btn quiet small', type: 'button', text: 'Remove', 'aria-label': `Stop always allowing ${origin}` });
          remove.addEventListener('click', () => {
            void call('allowed', { origin, on: false }).then(load);
          });
          return el('li', {}, el('span', { text: origin }), remove);
        })
      : [el('li', { class: 'none', text: 'No sites yet.' })]),
  );

  const rules = byId<HTMLFormElement>('rules');
  for (const control of rules.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>('input, textarea, button')) {
    if (control.id !== 'same-origin') control.disabled = locked;
  }
  setValue('blocked', p.sites.block.join('\n'));
  setValue('offlimits', p.off_limits.join('\n'));
  setValue('openidiom-words', p.navigation.needs_say_so.join(', '));
  for (const box of rules.querySelectorAll<HTMLInputElement>('input[name=mask]')) box.checked = p.redact.includes(box.value);

  const source = byId('policy-source');
  source.className = `tag${locked ? ' lock' : ''}`;
  source.textContent = locked ? 'From your administrator' : v.policy.source === 'person' ? 'Your own' : 'Built-in';
  byId('policy-hint').textContent = locked
    ? 'The policy your administrator set, as it was sent. It cannot be edited here.'
    : 'Everything above, and more, as one file in YAML or JSON. Changes are checked as you type.';
  const editor = byId<HTMLTextAreaElement>('policy');
  editor.readOnly = locked;
  if (!policyDirty || locked) {
    editor.value = v.policy.text;
    policyDirty = false;
  }
  byId<HTMLButtonElement>('policy-save').disabled = locked;
  byId<HTMLButtonElement>('policy-reset').disabled = locked;
  checkPolicy();
}

function renderAudit(v: SettingsView): void {
  const p = inForce(v);
  const locked = v.policy.locked;
  setValue('keep-days', String(p.trail.keep_days));
  byId<HTMLInputElement>('ask-text').checked = p.trail.ask_text;
  for (const control of byId('retention').querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) control.disabled = locked;
}

let voicesLoaded = false;

function renderVoice(v: SettingsView): void {
  byId<HTMLInputElement>('speak').checked = v.settings.speak;
  const rate = byId<HTMLInputElement>('rate');
  if (document.activeElement !== rate) rate.value = String(v.settings.rate);
  byId('rate-out').textContent = `${Number(rate.value).toFixed(1)}x`;
  const select = byId<HTMLSelectElement>('voice-name');
  if (!voicesLoaded) {
    voicesLoaded = true;
    chrome.tts.getVoices((voices) => {
      const options = [el('option', { value: '', text: "Chrome's default voice" })];
      for (const voice of voices ?? []) {
        if (!voice.voiceName) continue;
        // An online voice sends the line to its maker to be spoken, so the list says which ones do.
        const where = voice.remote ? 'online' : 'on this computer';
        options.push(el('option', { value: voice.voiceName, text: `${voice.voiceName} (${[voice.lang, where].filter(Boolean).join(', ')})` }));
      }
      select.replaceChildren(...options);
      select.value = view?.settings.voiceName ?? '';
      if (select.value !== (view?.settings.voiceName ?? '')) select.value = '';
    });
  } else if (document.activeElement !== select) {
    select.value = v.settings.voiceName;
  }
}

function renderTheme(v: SettingsView): void {
  const box = byId('themes');
  if (!box.querySelector('input')) {
    for (const [id, theme] of Object.entries(THEMES)) {
      const orb = el('span', { class: 'orb', 'aria-hidden': 'true' });
      const [a, b, c] = theme.stops;
      orb.style.background = `radial-gradient(circle at 32% 28%, rgba(255,255,255,0.55), rgba(255,255,255,0) 42%), linear-gradient(135deg, ${a}, ${b} 55%, ${c})`;
      const input = el('input', { type: 'radio', name: 'theme', value: id, 'aria-label': theme.name });
      input.addEventListener('change', () => {
        if (input.checked) void save({ theme: id });
      });
      box.append(el('label', { class: 'swatch' }, input, orb, el('span', { text: theme.name }), el('span', { class: 'mark', 'data-mark': id })));
    }
  }
  for (const input of box.querySelectorAll<HTMLInputElement>('input[name=theme]')) input.checked = input.value === v.settings.theme;
  for (const mark of box.querySelectorAll<HTMLElement>('.mark')) mark.textContent = mark.dataset.mark === v.settings.theme ? 'In use' : '';
}

/* ------------------------------------------------------------------ */
/* Model events                                                        */
/* ------------------------------------------------------------------ */

for (const radio of document.querySelectorAll<HTMLInputElement>('input[name=kind]')) {
  radio.addEventListener('change', () => {
    if (!radio.checked) return;
    const kind = radio.value as ModelKind;
    // The allowance server is asked for from this click, so its calls do not depend on its own CORS rules.
    const asked = kind === 'allowance' && view ? askForOrigin(originOf(view.allowance.url)) : Promise.resolve(true);
    void asked.then(() => save({ model: { kind }, chosen: true }));
  });
}

const KEY_ORIGIN: Record<KeyProvider, () => string> = {
  anthropic: () => ANTHROPIC_ORIGIN,
  gemini: () => GEMINI_ORIGIN,
  openai: () => originOf(byId<HTMLInputElement>('base-openai').value.trim()),
};

for (const provider of ['anthropic', 'openai', 'gemini'] as KeyProvider[]) {
  byId(`save-${provider}`).addEventListener('click', () => {
    const input = byId<HTMLInputElement>(`key-${provider}`);
    const key = input.value.trim();
    const origin = KEY_ORIGIN[provider]();
    if (provider === 'openai' && !origin) {
      say('test-result', 'Enter a base URL that starts with https:// or http:// first.', 'warn');
      return;
    }
    const asked = askForOrigin(origin);
    void (async () => {
      const granted = await asked;
      if (provider === 'openai') {
        const r = await save({ model: { openaiBaseURL: byId<HTMLInputElement>('base-openai').value.trim() } });
        if (!r.ok) {
          say('test-result', r.errors?.join(' ') ?? 'That address is not valid.', 'warn');
          return;
        }
      }
      const r = await call('key.save', { provider, key });
      input.value = '';
      view = r.view;
      if (view.settings.model.kind !== provider) await save({ model: { kind: provider }, chosen: true });
      else render();
      say(
        'test-result',
        key
          ? granted
            ? `Key saved. It is sent only to ${hostOf(origin)}.`
            : `Key saved. Chrome did not grant access to ${hostOf(origin)}, so the provider must accept calls from the browser.`
          : 'Key removed.',
        key && !granted ? 'warn' : 'ok',
      );
    })();
  });
}

for (const [id, field] of [
  ['model-anthropic', 'anthropicModel'],
  ['model-openai', 'openaiModel'],
  ['model-gemini', 'geminiModel'],
  ['base-openai', 'openaiBaseURL'],
] as const) {
  byId<HTMLInputElement>(id).addEventListener('change', (e) => {
    const value = (e.target as HTMLInputElement).value.trim();
    void save({ model: { [field]: value } }).then((r) => {
      if (!r.ok) say('test-result', r.errors?.join(' ') ?? 'That value is not valid.', 'warn');
    });
  });
}

byId('test').addEventListener('click', () => {
  say('test-result', 'Testing...');
  void call('model.test', {}).then(
    (r) => {
      say('test-result', r.message, r.ok ? 'ok' : 'warn');
      if (r.models?.length && view) {
        const kind = view.settings.model.kind;
        const list = kind === 'anthropic' || kind === 'openai' || kind === 'gemini' ? byId(`list-${kind}`) : null;
        list?.replaceChildren(...r.models.map((m) => el('option', { value: m.id, text: m.name ?? m.id })));
      }
    },
    () => say('test-result', 'The test could not run.', 'warn'),
  );
});

byId('allowance-check').addEventListener('click', () => {
  void call('allowance.refresh', {}).then((r) => {
    const meter = byId('allowance-meter');
    meter.textContent = r.meter ?? (r.error ? `Could not check: ${r.error}` : 'Unknown');
    meter.hidden = false;
  });
});

byId('save-allowance-url').addEventListener('click', () => {
  const url = byId<HTMLInputElement>('allowance-url').value.trim();
  const asked = url ? askForOrigin(originOf(url)) : Promise.resolve(true);
  void asked.then(() =>
    save({ model: { allowanceUrl: url } }).then((r) => {
      if (!r.ok) say('allowance-url-hint', r.errors?.join(' ') ?? 'That address is not valid.', 'warn');
    }),
  );
});

/* ------------------------------------------------------------------ */
/* Governance events                                                   */
/* ------------------------------------------------------------------ */

function savePolicyEdit(change: (p: Policy) => Policy, resultId: string): void {
  if (!view || view.policy.locked) return;
  const next = editPolicy(view.settings.policyText, change);
  if (!next.ok) {
    say(resultId, `Fix the policy file first: ${next.errors.join(' ')}`, 'warn');
    return;
  }
  policyDirty = false;
  void save({ policyText: next.text }).then((r) => say(resultId, r.ok ? 'Saved.' : (r.errors ?? []).join(' '), r.ok ? 'ok' : 'warn'));
}

byId<HTMLInputElement>('enabled').addEventListener('change', (e) => {
  const on = (e.target as HTMLInputElement).checked;
  savePolicyEdit((p) => ({ ...p, enabled: on }), 'rules-result');
});

const lines = (id: string): string[] =>
  byId<HTMLTextAreaElement>(id)
    .value.split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

byId<HTMLFormElement>('rules').addEventListener('submit', (e) => {
  e.preventDefault();
  const masks = [...document.querySelectorAll<HTMLInputElement>('input[name=mask]:checked')].map((b) => b.value);
  const words = byId<HTMLTextAreaElement>('openidiom-words')
    .value.split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  savePolicyEdit(
    (p) => ({
      ...p,
      sites: { ...p.sites, block: lines('blocked') },
      off_limits: lines('offlimits'),
      // Patterns the person wrote by hand in the file stay.
      redact: [...masks, ...p.redact.filter((r) => !MASKS.includes(r))],
      navigation: { ...p.navigation, needs_say_so: words },
    }),
    'rules-result',
  );
});

byId('allow-add-btn').addEventListener('click', () => {
  const raw = byId<HTMLInputElement>('allow-add').value.trim();
  const origin = originOf(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  if (!origin) {
    say('allow-result', 'Enter a web address, such as https://docs.example.com.', 'warn');
    return;
  }
  void askForOrigin(origin).then(async (granted) => {
    if (!granted) {
      say('allow-result', `Chrome did not allow ${hostOf(origin)}, so nothing changed.`, 'warn');
      return;
    }
    await call('allowed', { origin, on: true });
    byId<HTMLInputElement>('allow-add').value = '';
    say('allow-result', `Open Idiom will open by itself on ${hostOf(origin)}.`, 'ok');
    await load();
  });
});

let checkTimer = 0;
function checkPolicy(): void {
  const out = byId('policy-check');
  if (!view) return;
  if (view.policy.locked) {
    out.className = 'check';
    out.textContent = view.policy.errors.length ? `This policy has problems: ${view.policy.errors.join(' ')}` : 'In force. Set by your administrator.';
    return;
  }
  const r = readPersonPolicy(byId<HTMLTextAreaElement>('policy').value);
  if (r.ok) {
    out.className = 'check ok';
    out.textContent = policyDirty ? 'Looks good. Save to use it.' : 'In force.';
  } else {
    out.className = 'check warn';
    out.replaceChildren(el('strong', { text: `${plural(r.errors.length, 'problem')} to fix before saving:` }), el('ul', {}, ...r.errors.map((e) => el('li', { text: e }))));
  }
}

byId('policy').addEventListener('input', () => {
  policyDirty = true;
  clearTimeout(checkTimer);
  checkTimer = window.setTimeout(checkPolicy, 150);
});

byId('policy-save').addEventListener('click', () => {
  const text = byId<HTMLTextAreaElement>('policy').value;
  const check = readPersonPolicy(text);
  if (!check.ok) {
    checkPolicy();
    return;
  }
  policyDirty = false;
  void save({ policyText: text }).then((r) => {
    if (!r.ok) {
      const out = byId('policy-check');
      out.className = 'check warn';
      out.textContent = (r.errors ?? ['Saving failed.']).join(' ');
    }
  });
});

byId('policy-reset').addEventListener('click', () => {
  policyDirty = false;
  void save({ policyText: '' });
});

/* ------------------------------------------------------------------ */
/* Audit events                                                        */
/* ------------------------------------------------------------------ */

byId('audit-verify').addEventListener('click', () => {
  say('audit-verify-result', 'Checking every entry...');
  void call('trail.verify', {}).then(
    (r) => {
      if (r.ok) say('audit-verify-result', r.count ? `All ${plural(r.count, 'entry', 'entries')} check out. The chain is unbroken.` : 'The trail is empty.', 'ok');
      else say('audit-verify-result', `The chain breaks at entry ${(r.brokenAt ?? 0) + 1} of ${r.count}. An entry was changed or removed.`, 'warn');
      byId('audit-count').textContent = `${plural(r.count, 'entry', 'entries')} on this computer.`;
    },
    () => say('audit-verify-result', 'The trail could not be read.', 'warn'),
  );
});

function exportAs(format: 'jsonl' | 'otlp'): void {
  void call('trail.export', { format }).then((r) => {
    saveText(format === 'jsonl' ? `openidiom-trail-${today()}.jsonl` : `openidiom-trail-${today()}.otlp.json`, r.text, format === 'jsonl' ? 'application/jsonl' : 'application/json');
    say('audit-verify-result', `Exported ${plural(r.count, 'entry', 'entries')}.`, 'ok');
  });
}

byId('audit-jsonl').addEventListener('click', () => exportAs('jsonl'));
byId('audit-otlp').addEventListener('click', () => exportAs('otlp'));

byId<HTMLFormElement>('retention').addEventListener('submit', (e) => {
  e.preventDefault();
  const days = Math.round(Number(byId<HTMLInputElement>('keep-days').value));
  if (!Number.isFinite(days) || days < 1 || days > 3650) {
    say('retention-result', 'Pick a number of days from 1 to 3650.', 'warn');
    return;
  }
  const askText = byId<HTMLInputElement>('ask-text').checked;
  savePolicyEdit((p) => ({ ...p, trail: { ...p.trail, keep_days: days, ask_text: askText } }), 'retention-result');
});

function wireConfirm(id: string, run: () => Promise<string>): void {
  const box = byId(id);
  const first = box.querySelector<HTMLButtonElement>('[data-step=ask]')!;
  const q = box.querySelector<HTMLElement>('.confirm-q')!;
  const no = box.querySelector<HTMLButtonElement>('[data-step=no]')!;
  first.addEventListener('click', () => {
    q.hidden = false;
    first.hidden = true;
    no.focus();
  });
  no.addEventListener('click', () => {
    q.hidden = true;
    first.hidden = false;
    first.focus();
  });
  box.querySelector<HTMLButtonElement>('[data-step=yes]')!.addEventListener('click', () => {
    void run().then((text) => {
      q.hidden = true;
      first.hidden = false;
      first.focus();
      say('clear-result', text, 'ok');
    });
  });
}

wireConfirm('confirm-trail', () => call('trail.clear', {}).then(() => 'The trail is cleared.'));
wireConfirm('confirm-kept', () => call('keep.clear', {}).then(() => 'Findings and views are cleared.'));

/* ------------------------------------------------------------------ */
/* Voice events                                                        */
/* ------------------------------------------------------------------ */

byId<HTMLInputElement>('speak').addEventListener('change', (e) => void save({ speak: (e.target as HTMLInputElement).checked }));
byId<HTMLSelectElement>('voice-name').addEventListener('change', (e) => void save({ voiceName: (e.target as HTMLSelectElement).value }));
byId<HTMLInputElement>('rate').addEventListener('input', (e) => {
  byId('rate-out').textContent = `${Number((e.target as HTMLInputElement).value).toFixed(1)}x`;
});
byId<HTMLInputElement>('rate').addEventListener('change', (e) => void save({ rate: Number((e.target as HTMLInputElement).value) }));
byId('voice-test').addEventListener('click', () => void call('voice.test', {}));
byId('mic-setup').addEventListener('click', () => void chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') }));
byId('change-shortcuts').addEventListener('click', () => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

/* ------------------------------------------------------------------ */
/* Sections                                                            */
/* ------------------------------------------------------------------ */

const links = [...document.querySelectorAll<HTMLAnchorElement>('.side a')];
// A section picked from the menu stays marked while the page scrolls to it.
let pickedUntil = 0;
const markCurrent = (id: string): void => {
  for (const a of links) a.setAttribute('aria-current', String(a.dataset.section === id));
};
const atBottom = (): boolean => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
const lastSection = OPTIONS_SECTIONS[OPTIONS_SECTIONS.length - 1]!;

function goTo(section: string): void {
  if (!(OPTIONS_SECTIONS as string[]).includes(section)) return;
  const target = byId(section);
  pickedUntil = performance.now() + 500;
  markCurrent(section);
  target.scrollIntoView({ block: 'start' });
  target.focus({ preventScroll: true });
}

const seen = new IntersectionObserver(
  (items) => {
    if (performance.now() < pickedUntil) return;
    // The last section never reaches the top band, so at the bottom of the page it is the current one.
    if (atBottom()) return markCurrent(lastSection);
    for (const item of items) if (item.isIntersecting) markCurrent(item.target.id);
  },
  { rootMargin: '-80px 0px -60% 0px' },
);
for (const id of OPTIONS_SECTIONS) seen.observe(byId(id));
window.addEventListener(
  'scroll',
  () => {
    if (performance.now() >= pickedUntil && atBottom()) markCurrent(lastSection);
  },
  { passive: true },
);
for (const a of links) {
  a.addEventListener('click', (e) => {
    e.preventDefault();
    const section = a.dataset.section as OptionsSection;
    history.replaceState(null, '', `#${section}`);
    goTo(section);
  });
}

function connect(): void {
  let port: chrome.runtime.Port;
  try {
    port = chrome.runtime.connect({ name: 'openidiom-panel' });
  } catch {
    setTimeout(connect, 1000);
    return;
  }
  port.onMessage.addListener((msg: PanelPush) => {
    if (msg.t === 'settings') void load();
  });
  port.onDisconnect.addListener(() => setTimeout(connect, 500));
}

async function start(): Promise<void> {
  connect();
  await load();
  const asked = await call('options.take', {}).catch(() => ({ section: null }));
  const section = asked.section ?? location.hash.slice(1);
  if (section) goTo(section);
}

void start();
