/** The page at /admin, as one HTML text. Everything it shows is set as text, never as markup. */
export const ADMIN_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open Idiom activity</title>
<style>
:root{color-scheme:light dark;--bg:light-dark(#F3F4F6,#111318);--card:light-dark(#fff,#1A1D24);--ink:light-dark(#14161F,#F1F2F5);--mut:light-dark(#555B6B,#A3A9B8);--line:light-dark(#DDE0E6,#2C313C);--acc:light-dark(#2846C6,#95B1FF);--bad:light-dark(#A32018,#FF9C92);--good:light-dark(#17663A,#7FD6A2)}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 "DM Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:960px;margin:0 auto;padding:40px 20px 64px}
h1{margin:0;font-size:28px;line-height:1.2;letter-spacing:-.02em}
h2{margin:40px 0 12px;font-size:18px}
p{margin:6px 0 0;color:var(--mut);max-width:62ch}
form{max-width:380px;margin-top:24px}
label{display:block;font-weight:600;margin-bottom:6px}
input{width:100%;height:44px;padding:0 12px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:inherit;font:inherit}
button{height:44px;padding:0 16px;border:1px solid var(--line);border-radius:10px;background:var(--card);color:inherit;font:inherit;font-weight:600;cursor:pointer}
form button{margin-top:12px;background:var(--ink);border-color:var(--ink);color:var(--bg)}
button[aria-pressed=true]{background:var(--ink);border-color:var(--ink);color:var(--bg)}
:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.top{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start;justify-content:space-between}
.tabs{display:flex;flex-wrap:wrap;gap:8px;margin:28px 0 14px}
.tabs b{font-variant-numeric:tabular-nums;font-weight:600;opacity:.75;margin-left:4px}
.sum{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:28px 0 0}
.sum div{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px}
.sum dd{font-size:34px;line-height:1.1;font-weight:600;letter-spacing:-.02em;color:var(--ink);font-variant-numeric:tabular-nums}
.sum dt{color:var(--ink);font-weight:600;margin-top:4px}
.sum p{font-size:14px;margin:2px 0 0}
.list{list-style:none;margin:0;padding:0;background:var(--card);border:1px solid var(--line);border-radius:14px}
.list li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 16px;padding:14px 18px;border-top:1px solid var(--line)}
.list li:first-child{border-top:0}
.q{font-weight:600;overflow-wrap:anywhere}
.o{font-weight:600;font-size:14px;white-space:nowrap}
.o.unanswered,.o.error{color:var(--bad)}
.o.changed{color:var(--good)}
.d{grid-column:1/-1;font-size:14px;color:var(--mut);overflow-wrap:anywhere}
.none{padding:28px 18px;background:var(--card);border:1px solid var(--line);border-radius:14px;margin:0;max-width:none}
#set{margin:0;display:grid;grid-template-columns:minmax(120px,220px) minmax(0,1fr);background:var(--card);border:1px solid var(--line);border-radius:14px;padding:6px 18px}
dl,dt,dd{margin:0}
#set dt,#set dd{padding:10px 0}
#set dt{color:var(--mut)}
dd{overflow-wrap:anywhere}
.err{color:var(--bad)}
@media (max-width:760px){.sum{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:520px){main{padding-top:24px}.list li{grid-template-columns:minmax(0,1fr)}.o{white-space:normal}#set{grid-template-columns:minmax(0,1fr)}#set dt{padding-bottom:0}#set dd{padding-top:0}}
</style>
</head>
<body>
<main>
<div class="top"><div><h1>Open Idiom activity</h1><p id="about">What people asked in your app, and how it ended.</p></div><button id="again" type="button" hidden>Refresh</button></div>
<form id="gate"><label for="pass">Admin password</label><input id="pass" type="password" autocomplete="current-password" required><button>Open</button></form>
<p id="note" class="err" role="alert"></p>
<div id="shown" hidden>
<div class="sum" id="sum"></div>
<div class="tabs" id="tabs"></div>
<ul class="list" id="list"></ul>
<p class="none" id="none"></p>
<p id="ahead" hidden></p>
<h2>Settings in force</h2>
<dl id="set"></dl>
<p>These come from the server's settings and its policy file. Change them there and restart. An app can also have rules of its own.</p>
</div>
</main>
<template id="t-tab"><button type="button"><span></span><b></b></button></template>
<template id="t-row"><li><span class="q"></span><span class="o"></span><span class="d"></span></li></template>
<template id="t-sum"><div><dl><dd></dd><dt></dt></dl><p></p></div></template>
<template id="t-set"><dt></dt><dd></dd></template>
<script>
{
const $ = (id) => document.getElementById(id);
const copy = (id) => $(id).content.cloneNode(true);
const NAMES = { shown: 'Shown on the page', unshown: 'Not on the page', answered: 'Answered', changed: 'Approved and done', declined: 'Declined', blocked: 'Blocked by a rule', unanswered: 'No answer', waiting: 'Left waiting', opened: 'Opened a page', handed: 'Passed to your assistant', error: 'Something broke', unfinished: 'Not finished' };
const TABS = [
  ['All', () => true, 'Nothing yet. Ask something in your app, then press Refresh.'],
  ['No answer', (a) => a.outcome === 'unanswered' || a.outcome === 'error', 'Every ask found something.'],
  ['Approvals', (a) => ['changed', 'declined', 'waiting'].includes(a.outcome), 'No one has been asked to approve anything yet.'],
  ['Blocked', (a) => a.outcome === 'blocked', 'No rule has stopped an ask.'],
];
let pass = '';
let data = null;
let tab = 0;
try { pass = sessionStorage.getItem('openidiom-admin') || ''; } catch {}

function sums(v) {
  return [
    [v.opened, 'Opened it', 'Each time the page was opened'],
    [v.asked, 'Asked', v.spoke + ' of them by voice'],
    [v.joined, 'Joined moves up', 'Asked, and also pointed (' + v.pointed + '), got a view (' + v.views + ') or decided on a change'],
    [v.decided, 'Decided', v.cards ? 'Of ' + v.cards + ' who saw a card' : 'No one has seen a card yet'],
  ];
}
function draw() {
  $('sum').hidden = !data.visits;
  $('sum').replaceChildren(...(data.visits ? sums(data.visits) : []).map(([n, name, more]) => {
    const box = copy('t-sum').firstElementChild;
    box.querySelector('dd').textContent = n;
    box.querySelector('dt').textContent = name;
    box.querySelector('p').textContent = more;
    return box;
  }));
  $('tabs').replaceChildren(...TABS.map(([name, fits], i) => {
    const b = copy('t-tab').firstElementChild;
    b.children[0].textContent = name;
    b.children[1].textContent = data.asks.filter(fits).length;
    b.setAttribute('aria-pressed', String(i === tab));
    b.onclick = () => { tab = i; draw(); $('tabs').children[i].focus(); };
    return b;
  }));
  const asks = data.asks.filter(TABS[tab][1]);
  $('list').hidden = !asks.length;
  $('none').hidden = asks.length > 0;
  $('none').textContent = TABS[tab][2];
  $('list').replaceChildren(...asks.map((a) => {
    const li = copy('t-row').firstElementChild;
    const [q, o, d] = li.children;
    q.textContent = a.rows ? 'Rows from ' + a.rows.source : a.text || (a.about ? 'A change in the app' : 'Words not kept');
    o.textContent = NAMES[a.outcome] || a.outcome;
    o.classList.add(a.outcome);
    d.textContent = [new Date(a.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }), a.rows ? a.rows.marked + ' of ' + a.rows.of + ' marked' : '', a.page && (a.rows ? 'as ' : 'on ') + a.page, a.kept && 'answer brought from the page before', a.about && 'control: ' + a.about, a.rule && 'rule: ' + a.rule, a.ms != null && (a.ms / 1000).toFixed(1) + ' s'].filter(Boolean).join(' \\u00b7 ');
    return li;
  }));
  $('ahead').hidden = !data.ahead;
  $('ahead').textContent = 'Pages read ahead, before anyone opened them: ' + data.ahead;
  $('set').replaceChildren(...Object.entries(data.settings).flatMap(([k, v]) => {
    const row = copy('t-set');
    row.children[0].textContent = k;
    row.children[1].textContent = Array.isArray(v) ? v.join(', ') || 'None' : String(v);
    return [...row.children];
  }));
  $('about').textContent = 'What people asked in your app, and the rows its own assistant put on the page, in the last ' + (data.days === 1 ? 'day' : data.days + ' days') + ', and how it ended. It does not say who asked.';
}
async function load() {
  $('note').textContent = '';
  try {
    const res = await fetch('v1/admin', { headers: { authorization: 'Bearer ' + encodeURIComponent(pass) }, cache: 'no-store' });
    const body = await res.json();
    if (!res.ok) throw Object.assign(new Error(body.message), { status: res.status });
    data = body;
    try { sessionStorage.setItem('openidiom-admin', pass); } catch {}
    draw();
  } catch (err) {
    if (err.status === 401) { pass = ''; data = null; try { sessionStorage.removeItem('openidiom-admin'); } catch {} }
    $('note').textContent = err.status ? err.message : 'The server could not be reached.';
  }
  $('gate').hidden = !!data;
  $('shown').hidden = !data;
  $('again').hidden = !data;
  if (!data) $('pass').focus();
}
$('gate').addEventListener('submit', (e) => { e.preventDefault(); pass = $('pass').value; $('pass').value = ''; void load(); });
$('again').addEventListener('click', () => void load());
if (pass) void load();
}
</script>
</body>
</html>
`;
