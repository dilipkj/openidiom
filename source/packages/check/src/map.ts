/** The list of a page's controls: what Open Idiom can use, what it cannot, and what to do about each. */
import type { ControlGap } from '../../sdk/src/web/discover';

export interface MapBox { x: number; y: number; width: number; height: number }

export interface ControlMap {
  usable: number;
  total: number;
  /** What it found, by the name it would go by. guess: the name comes only from the words beside it. */
  named: { kind: string; label: string; box: MapBox; guess?: boolean }[];
  gaps: (Omit<ControlGap, 'el'> & { box: MapBox })[];
  /** Same-site frames whose controls were found. The words inside them are not read. */
  frames: number;
}

/** The most controls that go with one ask, unless the app sets `maxControls`. */
const PER_ASK = 30;
const KINDS: Record<string, string> = { button: 'button', field: 'field', choice: 'choice', toggle: 'switch', frame: 'frame' };

export const headline = (m: ControlMap): string => (m.total ? `Open Idiom can use ${m.usable} of ${m.total} controls on this page.` : 'There are no controls on this page.');

export function gapText(g: ControlMap['gaps'][number]): string {
  if (g.why === 'frame') return 'A frame from another site. Nothing on this page can see inside it.';
  if (g.why === 'dropdown') return 'A dropdown that draws its own list. Declare it in controls, with a set of your own.';
  return `A ${KINDS[g.kind]} with no name.`;
}

/** Things to know that are not one control. */
export function mapNotes(m: ControlMap): string[] {
  const out: string[] = [];
  if (m.usable > PER_ASK) out.push(`Only ${PER_ASK} controls go with one ask, what is on screen first. This page has ${m.usable}.`);
  if (m.frames) out.push(`${m.frames === 1 ? 'One frame' : `${m.frames} frames`} on this page: the controls inside can be used, but the words inside are not read or marked. Add Open Idiom to the page in the frame for that.`);
  return out;
}

export function formatMap(m: ControlMap): string[] {
  const out = [headline(m)];
  m.gaps.forEach((g, i) => out.push(`  ${i + 1}. ${gapText(g)}`, `     ${g.selector}${g.near ? `, in "${g.near}"` : ''}${g.hint && !g.selector.includes(g.hint) ? `, called ${g.hint} in the code` : ''}`));
  if (m.gaps.some((g) => g.why === 'no-name')) out.push('  Name one with aria-label in the markup, or with names in OpenIdiom.auto() when the markup is not yours.');
  const guessed = m.named.filter((c) => c.guess).map((c) => c.label);
  if (guessed.length) out.push(`  Named from the words beside them, worth a look: ${guessed.join(', ')}`);
  for (const n of mapNotes(m)) out.push(`  ${n}`);
  return out;
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** One page that stands alone: the picture with a number on each gap, and a place to name them. */
export function mapPage(m: ControlMap, opts: { url: string; picture: string | null; width: number; height: number }): string {
  const { width, height } = opts;
  const inside = (b: MapBox): boolean => b.x < width && b.y < height && b.x + b.width > 0 && b.y + b.height > 0;
  const at = (b: MapBox): string => `left:${((b.x / width) * 100).toFixed(2)}%;top:${((b.y / height) * 100).toFixed(2)}%;width:${((b.width / width) * 100).toFixed(2)}%;height:${((b.height / height) * 100).toFixed(2)}%`;
  const guessed = m.named.filter((c) => c.guess);
  const pins = opts.picture
    ? `<figure><img alt="The page that was checked" src="data:image/png;base64,${opts.picture}">${m.named.filter((c) => inside(c.box)).map((c) => `<i class="ok" style="${at(c.box)}" title="${esc(c.label)}"></i>`).join('')}${m.gaps.map((g, i) => (inside(g.box) ? `<a class="gap" href="#g${i + 1}" style="${at(g.box)}"><b>${i + 1}</b></a>` : '')).join('')}</figure>
<p class="key"><span class="k ok"></span>Can be used<span class="k gap"></span>Needs you</p>`
    : '';
  const gaps = m.gaps.map((g, i) => `<li id="g${i + 1}"><b class="n">${i + 1}</b><div><p>${esc(gapText(g))}${g.near ? ` In "${esc(g.near)}".` : ''}</p>
<code>${esc(g.selector)}</code>${g.hint && !g.selector.includes(g.hint) ? `<p class="dim">The code calls it <code>${esc(g.hint)}</code></p>` : ''}
${g.why === 'no-name' ? `<label>What do people call it?<input data-sel="${esc(g.selector)}" autocomplete="off"></label>` : ''}</div></li>`).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Open Idiom: what it can use on this page</title>
<style>
:root{color-scheme:light;--ink:#14161f;--dim:#5b6070;--line:#dfe2ea;--accent:#c2356f}
*{box-sizing:border-box}
body{margin:0 auto;max-width:1120px;padding:40px 24px 80px;font:16px/1.5 system-ui,sans-serif;color:var(--ink);background:#fff}
h1{font-size:30px;line-height:1.2;margin:0 0 6px;letter-spacing:-.01em}h2{font-size:20px;margin:40px 0 10px}p{margin:0 0 8px}
.dim,.key{color:var(--dim)}code{font:13px/1.5 ui-monospace,monospace;overflow-wrap:anywhere}
figure{position:relative;margin:24px 0 10px;border:1px solid var(--line);border-radius:8px;overflow:hidden}img{display:block;width:100%}
figure>i,figure>a{position:absolute;border-radius:3px}i.ok{border:1px solid #1e8e5a}a.gap{border:2px solid var(--accent)}
a.gap b,.n{display:grid;place-items:center;min-width:24px;height:24px;border-radius:12px;background:var(--accent);color:#fff;font-size:13px}
a.gap b{position:absolute;left:0;bottom:100%;min-width:17px;height:17px;font-size:11px}
.key{font-size:14px}.k{display:inline-block;width:14px;height:14px;border-radius:3px;margin:0 6px 0 18px;vertical-align:-2px}.k.ok{border:1px solid #1e8e5a;margin-left:0}.k.gap{border:2px solid var(--accent)}
ol{list-style:none;margin:0;padding:0}ol li{display:flex;gap:14px;padding:16px 0;border-top:1px solid var(--line)}ol li:target{background:#fdf1f6}li>div{flex:1;min-width:0}
label{display:block;margin-top:10px;font-size:14px;color:var(--dim)}input{display:block;width:100%;max-width:340px;margin-top:4px;padding:9px 11px;font:inherit;color:var(--ink);border:1px solid #a9afbd;border-radius:6px}
pre{margin:0 0 10px;padding:16px;background:#f5f6f9;border-radius:8px;overflow:auto;font:13px/1.6 ui-monospace,monospace}
button{font:inherit;padding:9px 16px;border:0;border-radius:6px;background:var(--ink);color:#fff;cursor:pointer}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
</style></head><body>
<h1>${esc(headline(m))}</h1>
<p class="dim">${esc(opts.url)}</p>
${pins}
${m.gaps.length ? `<h2>What needs you</h2>\n<ol>${gaps}</ol>` : ''}
${m.gaps.some((g) => g.why === 'no-name') ? `<h2>Add this to your OpenIdiom.auto() call</h2>
<p>Type the names above first. This works when you cannot change the app's own markup. If you can, an <code>aria-label</code> on each one also helps people who use a screen reader.</p>
<pre id="out"></pre><button id="copy" type="button">Copy</button>` : ''}
${guessed.length ? `<h2>Worth a look</h2><p>These names come from the words beside each control: ${guessed.map((c) => esc(c.label)).join(', ')}.</p>` : ''}
${mapNotes(m).map((n) => `<p>${esc(n)}</p>`).join('')}
<script>
const out = document.getElementById('out');
if (out) {
  const fields = [...document.querySelectorAll('input[data-sel]')];
  const show = () => {
    const lines = fields.filter((f) => f.value.trim()).map((f) => '  ' + JSON.stringify(f.dataset.sel) + ': ' + JSON.stringify(f.value.trim()) + ',');
    out.textContent = lines.length ? 'names: {\\n' + lines.join('\\n') + '\\n},' : 'Nothing named yet.';
  };
  fields.forEach((f) => f.addEventListener('input', show));
  document.getElementById('copy').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    try { await navigator.clipboard.writeText(out.textContent); button.textContent = 'Copied'; }
    catch { getSelection().selectAllChildren(out); button.textContent = 'Selected. Press Ctrl or Cmd and C'; }
  });
  show();
}
</script></body></html>
`;
}
