/*
 * Build-time only: HTML for the parts of the page that come from data, so they read the same with
 * JavaScript off. scripts/build-site.mjs bundles this for Node and drops the result into index.html.
 */
import { ASKS, ASK_IDS, CARD, NOTE, SAYS, STATE_NAMES, STATE_NOTES } from './script';
import { POLICY_NOTES, POLICY_YAML } from './content';
import { row, runs, type Entry, type TrailData } from './trail-view';
import data from './trail.json';

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const TRAIL = runs(data as unknown as TrailData).approve;

/* ---- the policy file, coloured, with margin notes ---- */

function value(v: string): string {
  const t = v.trim();
  if (!t) return '';
  if (/^\[.*\]$/.test(t)) {
    const items = t.slice(1, -1).split(',').map((x) => x.trim()).filter(Boolean);
    return `<span class="yp">[</span>${items.map((x) => `<span class="yv">${esc(x)}</span>`).join('<span class="yp">, </span>')}<span class="yp">]</span>`;
  }
  if (/^(true|false)$/.test(t)) return `<span class="yb">${t}</span>`;
  if (/^\d+$/.test(t)) return `<span class="yb">${t}</span>`;
  if (/^".*"$/.test(t)) return `<span class="ys">${esc(t)}</span>`;
  return `<span class="yv">${esc(t)}</span>`;
}

export function policyHTML(): string {
  const lines = POLICY_YAML.replace(/\n$/, '').split('\n');
  const out = lines.map((line) => {
    const item = /^(\s*)- (.*)$/.exec(line);
    let code: string;
    let note = '';
    if (item) {
      code = `${item[1]}<span class="yp">- </span>${value(item[2]!)}`;
    } else {
      const m = /^(\s*)([a-z_]+):(.*)$/.exec(line)!;
      code = `${m[1]}<span class="yk">${m[2]}</span><span class="yp">:</span>${m[3] ? ' ' + value(m[3]) : ''}`;
      const n = POLICY_NOTES[m[2]!];
      if (n) note = `<span class="yn" aria-hidden="true">${esc(n)}</span>`;
    }
    return `<span class="yl${note ? ' has-note' : ''}"><span class="yc">${code}</span>${note}</span>`;
  });
  return `<pre class="yaml" tabindex="0" role="region" aria-label="openidiom.policy.yaml"><code id="policy-yaml">${out.join('')}</code></pre>`;
}

/* ---- the trail ---- */

function rowHTML(e: Entry, chain: boolean): string {
  const r = row(e);
  const rule = r.rule ? `<code class="rr-r">${esc(r.rule)}</code>` : '';
  const hash = chain ? `<span class="rr-h"><span class="sr-only">hash </span>${esc(r.hash)}</span>` : '';
  return `<li class="rr tone-${r.tone}"><span class="rr-seq">${esc(r.seq)}</span><span class="rr-l">${esc(r.label)}</span><span class="rr-d">${esc(r.detail)}</span>${rule}${hash}</li>`;
}

function groups(entries: Entry[]): Entry[][] {
  const out: Entry[][] = [];
  for (const e of entries) {
    const last = out[out.length - 1];
    if (last && last[0]!.ask === e.ask) last.push(e);
    else out.push([e]);
  }
  return out;
}

/* One step of an ask as a node on a line: an icon, a name and the rule or count that goes with it. */
interface Node { icon: string; label: string; sub: string; tone: 'info' | 'allow' | 'ask' | 'mark'; mono: boolean }

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const text = (v: unknown): string => (v == null ? '' : String(v));

function node(e: Entry): Node | null {
  const d = e.data ?? {};
  switch (e.type) {
    case 'read': {
      const masked = num((d.redacted as Record<string, unknown> | undefined)?.email);
      return { icon: 'eye', label: 'Read', sub: `${num(d.passages)} passages${masked ? `, ${masked} email masked` : ''}`, tone: 'info', mono: false };
    }
    case 'model':
      return { icon: 'spark', label: 'Model', sub: d.provider === 'proxy' ? 'through your proxy' : text(d.provider), tone: 'info', mono: false };
    case 'action': {
      const verb = text(d.do);
      const tone = d.verdict === 'ask' ? 'ask' : verb === 'highlight' ? 'mark' : 'allow';
      const names: Record<string, [string, string]> = {
        go: ['go', 'Go'], highlight: ['marker', 'Highlight'], say: ['sound', 'Say'], finding: ['keep', 'Keep'], fill: ['pencil', 'Fill'], press: ['press', 'Press'],
      };
      const [icon, label] = names[verb] ?? ['go', verb];
      return { icon, label, sub: text(d.rule), tone, mono: true };
    }
    case 'approval':
      return d.decision === 'approved'
        ? { icon: 'check', label: 'Your say-so', sub: `approved by ${text(d.how) || 'you'}`, tone: 'allow', mono: false }
        : { icon: 'ask', label: 'Card', sub: 'waits for you', tone: 'ask', mono: false };
    case 'ran':
      return { icon: 'check', label: 'Ran', sub: text(d.control), tone: 'allow', mono: true };
    default:
      return null;
  }
}

function outcome(g: Entry[]): { text: string; tone: string } {
  if (g.some((e) => e.type === 'ran')) return { text: 'Changed after your say-so', tone: 'ask' };
  if (g.some((e) => e.type === 'action' && e.data.do === 'highlight')) return { text: 'Shown and kept', tone: 'allow' };
  return { text: 'Nothing done', tone: 'info' };
}

/*
 * What each ask looked like in the app, drawn small: the row that was marked, the field that changed
 * behind its card, the button the policy kept out of reach.
 */
function scene(n: number): string {
  const said = `<p class="tu-say"><span class="ext-orb"></span>${esc(SAYS[n] ?? '')}</p>`;
  if (n === 1) {
    return `<div class="tu" aria-hidden="true"><p class="tu-bar"><i></i>Northbeam <span>Deals</span></p>
<p class="tu-row"><span>Acme Corp renewal</span><span class="tu-tag">Proposal</span><b><mark>$48,000</mark></b><em>${esc(NOTE)}</em></p>
<p class="tu-row dim"><span>Globex pilot</span><span class="tu-tag">Discovery</span><b>$22,000</b></p>${said}</div>`;
  }
  if (n === 2) {
    return `<div class="tu" aria-hidden="true"><p class="tu-bar"><i></i>Northbeam <span>Acme Corp renewal</span></p>
<p class="tu-form"><span class="tu-f"><small>Close date</small><b><mark>Jan 30, 2027</mark></b></span><span class="tu-card"><small>Open Idiom wants to</small><b>${esc(CARD.title)}</b><span class="tu-ok"><svg class="i"><use href="#i-check"/></svg>Approved by you</span></span></p>${said}</div>`;
  }
  return `<div class="tu" aria-hidden="true"><p class="tu-bar"><i></i>Northbeam <span>Contacts</span></p>
<p class="tu-form"><span class="tu-btn"><svg class="i"><use href="#i-lock"/></svg>Email all contacts</span><span class="tu-off">Off by policy. Open Idiom never sees this button.</span></p>${said}</div>`;
}

/** The three asks of the demo, each as a small view of the app with its steps under it, chained by hash. */
export function receiptsHTML(): string {
  return groups(TRAIL).map((g, i) => {
    const first = g[0]!;
    const n = ASK_IDS.indexOf(first.ask);
    const out = outcome(g);
    const nodes = g.map(node).filter((x): x is Node => x !== null);
    const link = i === 0 ? '' : `<li class="tlink" aria-label="Chained to the ask before by hash ${esc(row(first).prev)}"><span><svg class="i" aria-hidden="true"><use href="#i-link"/></svg>${esc(row(first).prev)}</span></li>\n`;
    return `${link}<li class="tc" data-reveal>
<div class="tc-h"><span class="tc-n">${i + 1}</span><p class="tc-q"><svg class="i" aria-hidden="true"><use href="#i-mic"/></svg>${esc(ASKS[n] ?? '')}</p><span class="tc-out tone-${out.tone}">${esc(out.text)}</span></div>
${scene(n)}
<ol class="tflow">${nodes.map((x, k) => `<li class="tn tn-${x.tone}" style="--i:${k}" title="${esc(x.sub)}"><span class="tn-i"><svg class="dg" aria-hidden="true"><use href="#d-${x.icon}"/></svg></span><b>${esc(x.label)}</b><small class="sr-only">${esc(x.sub)}</small></li>`).join('')}</ol>
<p class="tc-f"><span>${esc(row(g.find((e) => e.type === 'done') ?? first).detail)}</span><span class="tc-id">${g.length} entries <span aria-hidden="true">·</span> ask ${esc(first.ask)}</span></p>
</li>`;
  }).join('\n');
}

export function rawHTML(): string {
  return TRAIL.map((e) => esc(JSON.stringify(e))).join('\n');
}

/** What the live trail shows with JavaScript off: the first ask, complete. */
export function liveHTML(): string {
  return TRAIL.filter((e) => e.ask === ASK_IDS[1]).map((e) => rowHTML(e, false)).join('');
}

export const COUNTS = { entries: TRAIL.length, head: row(TRAIL[TRAIL.length - 1]!).hash };

/** The chain head after the first ask: what the live trail shows with JavaScript off. */
export function liveHeadHTML(): string {
  const first = TRAIL.filter((e) => e.ask === ASK_IDS[1]);
  return esc(row(first[first.length - 1]!).hash);
}

/* ---- the state panel: every state's text, unseen, in the live one's cell, so the panel keeps one height ---- */

export function stateSizesHTML(): string {
  return (Object.keys(STATE_NAMES) as (keyof typeof STATE_NAMES)[])
    .map((k) => `<p class="st-size" aria-hidden="true"><span class="st-name">${esc(STATE_NAMES[k])}</span><span class="st-note">${esc(STATE_NOTES[k])}</span></p>`)
    .join('');
}

/** The hero's words, which come from the sample app. */
export function wordsHTML(): Record<string, string> {
  return {
    '<!-- @note -->': esc(NOTE),
    '<!-- @said-1 -->': esc(SAYS[1]!),
    '<!-- @card-title -->': esc(CARD.title),
    '<!-- @card-detail -->': esc(CARD.detail),
    '<!-- @card-note -->': esc(CARD.note),
    '<!-- @card-button -->': esc(CARD.button),
  };
}
