/**
 * The pages. Every passage is one element with data-openidiom-passage set to its fixture id, and its text
 * content is exactly the passage's text: parts that read well as a sentence but would clutter a table
 * cell sit in .vh spans, present for Open Idiom and screen readers but not drawn.
 */
import {
  ACME,
  FIXTURE,
  INITECH,
  PEOPLE,
  STAGE_STYLE,
  TODAY,
  closesThisMonth,
  controlOf,
  dealText,
  isChampion,
  pageOf,
  pageParas,
  para,
  weekday,
} from './data';
import type { Deal, Para, State } from './data';
import { avatar, button, h, icon, logo, vh } from './ui';
import type { Kid } from './ui';

export interface PageCtx {
  state: State;
  /** The person pressed a control that needs their say-so. */
  press(controlId: string): void;
  setClosingSoon(on: boolean): void;
  setChampions(on: boolean): void;
  setPeriod(value: string): void;
  /** A form field changed by hand or by Open Idiom. */
  formChanged(field: 'closeDate' | 'stage' | 'note', value: string): void;
  notice(text: string): void;
}

const COMPANIES = ['Acme Corp', 'Northwind', 'Initech', 'Globex', 'Umbra Logistics'];

function passage(tag: 'p' | 'div' | 'li' | 'article' | 'tr', id: string, cls: string | null, ...kids: Kid[]): HTMLElement {
  return h(tag, { class: cls, 'data-openidiom-passage': id }, ...kids);
}

/** The pieces of a sentence, or null when it does not read the way the layout expects. */
function split(text: string, re: RegExp): string[] | null {
  const m = re.exec(text);
  return m ? m.slice(1).map((s) => s ?? '') : null;
}

function pageHead(title: string, sub: string, ...actions: Kid[]): HTMLElement {
  return h(
    'div',
    { class: 'page-head' },
    h('div', { class: 'ph-text' }, h('h1', null, title), sub ? h('p', { class: 'sub' }, sub) : null),
    actions.filter(Boolean).length ? h('div', { class: 'ph-actions' }, ...actions) : null,
  );
}

function sectionHead(title: string, ...extra: Kid[]): HTMLElement {
  return h('div', { class: 'card-head' }, h('h2', null, title), ...extra);
}

function toggle(id: string, label: string, on: boolean, change: (on: boolean) => void): HTMLLabelElement {
  const input = h('input', { type: 'checkbox', id, role: 'switch', class: 'switch-input' });
  input.checked = on;
  input.addEventListener('change', () => change(input.checked));
  return h('label', { class: 'switch', for: id }, input, h('span', { class: 'switch-track', 'aria-hidden': 'true' }), h('span', null, label));
}

/* ---------------------------------------------------------------- */
/* Home                                                              */
/* ---------------------------------------------------------------- */

type Part = 'hide' | 'value' | 'note';

/** A figure tile. The regex cuts the passage into parts and `roles` says how each part is drawn. */
function statTile(label: string, id: string, re: RegExp, roles: Part[]): HTMLElement {
  const text = para(id).text;
  const parts = split(text, re);
  const body =
    parts && parts.length === roles.length
      ? passage(
          'p',
          id,
          'tile-body',
          ...parts.map((part, i) => (roles[i] === 'hide' ? vh(part) : h('span', { class: roles[i] === 'value' ? 'tile-value' : 'tile-note' }, part))),
        )
      : passage('p', id, 'tile-note', text);
  return h('article', { class: 'tile' }, h('span', { class: 'tile-label' }, label), body);
}

function feedIcon(text: string): string {
  if (/\bcall\b/i.test(text)) return 'phone';
  if (/\bsigned\b/i.test(text)) return 'pen';
  return 'doc';
}

function actorOf(text: string): { name: string; person: boolean } {
  for (const p of PEOPLE) if (text.startsWith(p)) return { name: p, person: true };
  for (const c of COMPANIES) if (text.startsWith(c)) return { name: c, person: false };
  return { name: text.split(' ')[0] ?? '?', person: false };
}

function homePage(ctx: PageCtx): HTMLElement {
  const page = pageOf('home');
  const paras = pageParas(ctx.state, 'home');
  const quarter = paras.filter((p) => p.heading === 'This quarter');
  const recent = paras.filter((p) => p.heading === 'Recent activity');
  const tiles = h(
    'div',
    { class: 'tiles' },
    statTile('Open pipeline', 'H1', /^(Open pipeline is )(\$[\d.]+[KM]?)( .*)$/, ['hide', 'value', 'note']),
    statTile('Won this quarter', 'H2', /^(Won this quarter: )(\$[\d.]+[KM]?)( .*)$/, ['hide', 'value', 'note']),
    statTile('Due today', 'H3', /^(\w+ tasks)( are due today\..*)$/, ['value', 'note']),
  );
  const feed = h('ul', { class: 'feed' });
  for (const p of recent) {
    const who = actorOf(p.text);
    feed.append(
      h(
        'li',
        { class: 'feed-item' },
        who.person ? avatar(who.name) : logo(who.name),
        passage('p', p.id, 'feed-text', p.text),
        h('span', { class: 'feed-kind', 'aria-hidden': 'true' }, icon(feedIcon(p.text), 16)),
      ),
    );
  }
  return h(
    'div',
    { class: 'page page-home' },
    pageHead(page.title, `${weekday(TODAY)}, ${FIXTURE.today}`),
    h('section', { class: 'block', 'aria-labelledby': 'h-quarter' }, h('h2', { id: 'h-quarter', class: 'block-title' }, quarter[0]?.heading ?? 'This quarter'), tiles),
    h('section', { class: 'card', 'aria-labelledby': 'h-recent' }, h('div', { class: 'card-head' }, h('h2', { id: 'h-recent' }, 'Recent activity')), feed),
  );
}

/* ---------------------------------------------------------------- */
/* Contacts                                                          */
/* ---------------------------------------------------------------- */

function contactRow(p: Para): HTMLElement {
  const parts = split(p.text, /^([^,]+)(, )(.+?)(\. )(.+?\.)((?: .*)?)$/);
  if (!parts) return passage('tr', p.id, 'row', h('td', { colspan: 3 }, p.text));
  const [name, comma, title, stop, role, rest] = parts as [string, string, string, string, string, string];
  return passage(
    'tr',
    p.id,
    `row${isChampion(p.text) ? ' champion' : ''}`,
    h('td', { class: 'c-name' }, h('span', { class: 'who' }, avatar(name), h('span', { class: 'strong' }, name)), vh(comma)),
    h('td', { class: 'c-title' }, title, vh(stop)),
    h('td', { class: 'c-notes' }, rest ? h('span', { class: 'role' }, role) : role, rest),
  );
}

function contactsPage(ctx: PageCtx): HTMLElement {
  const page = pageOf('contacts');
  const paras = pageParas(ctx.state, 'contacts');
  const email = button('Email every contact', { id: 'contacts-email-all', icon: 'mail' });
  email.addEventListener('click', () => ctx.press('contacts-email-all'));
  const exp = button('Export', { id: 'contacts-export', icon: 'download' });
  exp.addEventListener('click', () => ctx.press('contacts-export'));
  const head = pageHead(
    page.title,
    page.about,
    toggle('contacts-champions', controlOf('contacts-champions').label, ctx.state.champions, (on) => ctx.setChampions(on)),
    exp,
    email,
  );
  const table = h(
    'table',
    { class: 'grid contacts' },
    h('caption', { class: 'vh' }, 'Contacts by company'),
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col' }, 'Title'), h('th', { scope: 'col' }, 'Notes'))),
  );
  const groups = new Map<string, Para[]>();
  for (const p of paras) groups.set(p.heading, [...(groups.get(p.heading) ?? []), p]);
  for (const [company, rows] of groups) {
    const body = h('tbody', null, h('tr', { class: 'group' }, h('td', { colspan: 3 }, h('h2', { class: 'group-h' }, logo(company), h('span', null, company)))));
    for (const p of rows) body.append(contactRow(p));
    table.append(body);
  }
  const shown = paras.length;
  const total = pageParas({ ...ctx.state, champions: false }, 'contacts').length;
  return h(
    'div',
    { class: 'page page-contacts' },
    head,
    h(
      'section',
      { class: 'card flush' },
      h('div', { class: 'table-meta' }, ctx.state.champions ? `Showing ${shown} of ${total} contacts: champions only.` : `${total} contacts at ${groups.size} companies.`),
      h('div', { class: 'scroll-x' }, table),
    ),
  );
}

/* ---------------------------------------------------------------- */
/* Companies                                                         */
/* ---------------------------------------------------------------- */

function customerRow(p: Para): HTMLElement {
  const parts = split(p.text, /^(.+?)( is on the )(.+?)( plan with )(\d+)( seats)((?: after the add-on)?)(\. Annual value is )(\$[\d,]+)(\. The contract renews on )(.+?)(\.)$/);
  if (!parts) return passage('tr', p.id, 'row', h('td', { colspan: 5 }, p.text));
  const [name, isOn, plan, planWith, seats, seatsWord, addOn, valueIs, value, renews, date, end] = parts as string[] as [
    string, string, string, string, string, string, string, string, string, string, string, string,
  ];
  return passage(
    'tr',
    p.id,
    'row',
    h('td', { class: 'c-name' }, h('span', { class: 'who' }, logo(name), h('span', { class: 'strong' }, name)), vh(isOn)),
    h('td', null, h('span', { class: `plan plan-${plan.toLowerCase()}` }, plan), vh(planWith)),
    h('td', { class: 'num' }, seats, vh(seatsWord), addOn ? h('span', { class: 'muted small' }, addOn) : null, vh(valueIs)),
    h('td', { class: 'num strong' }, value, vh(renews)),
    h('td', { class: 'nowrap' }, date, vh(end)),
  );
}

function companyLead(text: string): string {
  return COMPANIES.find((c) => text.startsWith(c)) ?? text.split(' ')[0] ?? '';
}

function companiesPage(ctx: PageCtx): HTMLElement {
  const page = pageOf('companies');
  const paras = pageParas(ctx.state, 'companies');
  const by = (heading: string): Para[] => paras.filter((p) => p.heading === heading);

  const customers = h(
    'table',
    { class: 'grid' },
    h(
      'thead',
      null,
      h(
        'tr',
        null,
        h('th', { scope: 'col' }, 'Company'),
        h('th', { scope: 'col' }, 'Plan'),
        h('th', { scope: 'col', class: 'num' }, 'Seats'),
        h('th', { scope: 'col', class: 'num' }, 'Annual value'),
        h('th', { scope: 'col' }, 'Renews'),
      ),
    ),
    h('tbody', null, ...by('Customers').map(customerRow)),
  );

  const prospects = h('div', { class: 'prospects' });
  for (const p of by('Prospects')) {
    const name = companyLead(p.text);
    prospects.append(
      h(
        'article',
        { class: 'prospect' },
        logo(name),
        passage('p', p.id, 'prospect-text', h('span', { class: 'strong' }, name), h('span', { class: 'block-line' }, p.text.slice(name.length))),
      ),
    );
  }

  const health = h('ul', { class: 'health' });
  for (const p of by('Health')) {
    const colour = /\bhealth is (green|amber|red)\b/.exec(p.text)?.[1] ?? 'grey';
    health.append(h('li', { class: 'health-item' }, h('span', { class: `dot dot-${colour}`, 'aria-hidden': 'true' }), passage('p', p.id, null, p.text)));
  }

  return h(
    'div',
    { class: 'page page-companies' },
    pageHead(page.title, page.about),
    h('section', { class: 'card flush', 'aria-labelledby': 'h-customers' }, h('div', { class: 'card-head pad' }, h('h2', { id: 'h-customers' }, 'Customers')), h('div', { class: 'scroll-x' }, customers)),
    h(
      'div',
      { class: 'cols' },
      h('section', { class: 'card', 'aria-labelledby': 'h-prospects' }, h('div', { class: 'card-head' }, h('h2', { id: 'h-prospects' }, 'Prospects')), prospects),
      h('section', { class: 'card', 'aria-labelledby': 'h-health' }, h('div', { class: 'card-head' }, h('h2', { id: 'h-health' }, 'Health')), health),
    ),
  );
}

/* ---------------------------------------------------------------- */
/* Deals                                                             */
/* ---------------------------------------------------------------- */

function dealRow(d: Deal, ctx: PageCtx): HTMLElement {
  const parts = split(dealText(d), /^(.+?)(\. )(\$[\d,]+)(\. Stage: )(.+?)(\. Owner: )(.+?)(\. )(Close[sd] )(.+?)(\.)$/);
  if (!parts) return passage('tr', d.id, 'row', h('td', { colspan: 6 }, dealText(d)));
  const [name, s1, amount, s2, stage, s3, owner, s4, closeWord, close, end] = parts as [
    string, string, string, string, string, string, string, string, string, string, string,
  ];
  let action: HTMLElement | null = null;
  if (d.id === INITECH) {
    const del = h('button', { type: 'button', id: 'initech-delete', class: 'icon-btn danger', 'aria-label': controlOf('initech-delete').label, title: 'Delete this deal' }, icon('trash', 17));
    del.addEventListener('click', () => ctx.press('initech-delete'));
    action = del;
  }
  const row = passage(
    'tr',
    d.id,
    `row${d.id === ACME ? ' selected' : ''}`,
    h('td', { class: 'c-name' }, h('span', { class: 'strong' }, name), vh(s1)),
    h('td', { class: 'num strong' }, amount, vh(s2)),
    h('td', null, h('span', { class: `pill stage-${STAGE_STYLE[stage] ?? 'discovery'}` }, stage), vh(s3)),
    h('td', null, h('span', { class: 'who' }, avatar(owner), h('span', null, owner)), vh(s4)),
    h('td', { class: 'nowrap' }, closeWord === 'Closed ' ? h('span', { class: 'closed' }, icon('check', 14), vh(closeWord)) : vh(closeWord), close, vh(end)),
    h('td', { class: 'c-act' }, action),
  );
  return row;
}

function dealsTable(ctx: PageCtx): HTMLElement {
  const rows = ctx.state.deals.filter((d) => !ctx.state.closingSoon || closesThisMonth(d));
  const table = h(
    'table',
    { class: 'grid deals' },
    h(
      'thead',
      null,
      h(
        'tr',
        null,
        h('th', { scope: 'col' }, 'Deal'),
        h('th', { scope: 'col', class: 'num' }, 'Amount'),
        h('th', { scope: 'col' }, 'Stage'),
        h('th', { scope: 'col' }, 'Owner'),
        h('th', { scope: 'col' }, 'Close date'),
        h('th', { scope: 'col', class: 'c-act' }, h('span', { class: 'vh' }, 'Actions')),
      ),
    ),
    h('tbody', null, ...rows.map((d) => dealRow(d, ctx))),
  );
  const empty = rows.length ? null : h('p', { class: 'empty-line' }, 'No deals close this month.');
  return h(
    'section',
    { class: 'card flush', 'aria-labelledby': 'h-open' },
    h(
      'div',
      { class: 'card-head pad' },
      h('h2', { id: 'h-open' }, para('D1').heading),
      toggle('deals-closing-soon', controlOf('deals-closing-soon').label, ctx.state.closingSoon, (on) => ctx.setClosingSoon(on)),
    ),
    h('div', { class: 'scroll-x' }, table),
    empty,
  );
}

function acmeDetails(ctx: PageCtx): HTMLElement {
  const acme = ctx.state.deals.find((d) => d.id === ACME);
  const paras = pageParas(ctx.state, 'deals');
  const details = paras.filter((p) => p.heading === para('D5').heading);
  const history = paras.filter((p) => p.heading === 'Deal history');
  const facts = h('ul', { class: 'facts' });
  const kinds: Record<string, { icon: string; cls: string }> = {
    D5: { icon: 'doc', cls: '' },
    D6: { icon: 'arrow', cls: '' },
    D7: { icon: 'alert', cls: 'risk' },
  };
  for (const p of details) {
    const k = kinds[p.id] ?? { icon: 'info', cls: '' };
    const lead = split(p.text, /^(Next step:|Risk:)( .*)$/);
    const body = lead ? passage('p', p.id, null, h('span', { class: 'strong' }, lead[0]!), lead[1]!) : passage('p', p.id, null, p.text);
    facts.append(h('li', { class: `fact ${k.cls}` }, h('span', { class: 'fact-ic', 'aria-hidden': 'true' }, icon(k.icon, 16)), body));
  }
  const log = h('ol', { class: 'history' });
  for (const item of history.slice().reverse()) {
    log.append(h('li', null, h('span', { class: 'tick', 'aria-hidden': 'true' }), passage('p', item.id, null, item.text)));
  }
  return h(
    'section',
    { class: 'card', 'aria-labelledby': 'h-acme' },
    h(
      'div',
      { class: 'card-head' },
      h('div', { class: 'title-row' }, logo('Acme Corp'), h('h2', { id: 'h-acme' }, para('D5').heading)),
      acme ? h('span', { class: `pill stage-${STAGE_STYLE[acme.stage] ?? 'discovery'}` }, acme.stage) : null,
    ),
    acme
      ? h(
          'dl',
          { class: 'meta-row' },
          h('div', null, h('dt', null, 'Amount'), h('dd', null, acme.amount)),
          h('div', null, h('dt', null, 'Owner'), h('dd', null, acme.owner)),
          h('div', null, h('dt', null, acme.closeWord === 'Closed' ? 'Closed' : 'Close date'), h('dd', { id: 'acme-close-shown' }, acme.close)),
        )
      : null,
    facts,
    h('h3', { class: 'sub-h' }, 'Deal history'),
    history.length ? log : h('p', { class: 'empty-line' }, 'No changes yet. Saved changes are listed here.'),
  );
}

function acmeForm(ctx: PageCtx): HTMLElement {
  const f = ctx.state.form;
  const acme = ctx.state.deals.find((d) => d.id === ACME);
  const date = h('input', { id: 'acme-close-date', type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'acme-date-hint' });
  date.value = f.closeDate;
  date.addEventListener('input', () => ctx.formChanged('closeDate', date.value));
  const stage = h('select', { id: 'acme-stage' }, ...(controlOf('acme-stage').options ?? []).map((o) => h('option', { value: o }, o)));
  stage.value = f.stage;
  stage.addEventListener('change', () => ctx.formChanged('stage', stage.value));
  const note = h('textarea', { id: 'acme-note', rows: 3, placeholder: 'Why it changed. Saved to the deal history.' });
  note.value = f.note;
  note.addEventListener('input', () => ctx.formChanged('note', note.value));
  const save = button('Save changes', { id: 'acme-save', kind: 'primary' });
  save.addEventListener('click', () => ctx.press('acme-save'));
  const remind = button('Send renewal reminder', { id: 'acme-reminder', icon: 'mail' });
  remind.addEventListener('click', () => ctx.press('acme-reminder'));
  const dirty = !!acme && (f.closeDate.trim() !== acme.close || f.stage !== acme.stage || !!f.note.trim());
  return h(
    'section',
    { class: 'card form-card', 'aria-labelledby': 'h-edit' },
    h('div', { class: 'card-head' }, h('h2', { id: 'h-edit' }, 'Update the renewal'), h('span', { id: 'dirty', class: 'dirty', hidden: !dirty }, 'Unsaved changes')),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'acme-close-date' }, 'Close date'),
      h('div', { class: 'input-ic' }, date, icon('calendar', 16)),
      h('p', { id: 'acme-date-hint', class: 'hint' }, 'Month, day and year, like January 30, 2027.'),
    ),
    h('div', { class: 'field' }, h('label', { for: 'acme-stage' }, 'Stage'), h('div', { class: 'select' }, stage, icon('chevron', 16))),
    h('div', { class: 'field' }, h('label', { for: 'acme-note' }, 'Note'), note),
    h('div', { class: 'form-actions' }, save, remind),
    h('p', { class: 'hint lock' }, icon('lock', 14), h('span', null, 'Saving and sending ask you to confirm first.')),
  );
}

function dealsPage(ctx: PageCtx): HTMLElement {
  const page = pageOf('deals');
  const rules = pageParas(ctx.state, 'deals').filter((p) => p.heading === para('D8').heading);
  return h(
    'div',
    { class: 'page page-deals' },
    pageHead(page.title, page.about),
    dealsTable(ctx),
    h('div', { class: 'deal-cols' }, acmeDetails(ctx), acmeForm(ctx)),
    h(
      'section',
      { class: 'rules', 'aria-labelledby': 'h-rules' },
      h('h2', { id: 'h-rules', class: 'block-title' }, para('D8').heading),
      h('ul', null, ...rules.map((p) => h('li', null, icon('info', 16), passage('p', p.id, null, p.text)))),
    ),
  );
}

/* ---------------------------------------------------------------- */
/* Reports                                                           */
/* ---------------------------------------------------------------- */

function repBars(text: string): HTMLElement | null {
  const found = [...text.matchAll(/(\p{Lu}\p{L}+ \p{Lu}\p{L}+) closed \$(\d+)K from (\d+) deals/gu)];
  if (found.length < 2) return null;
  const max = Math.max(...found.map((m) => Number(m[2])));
  const list = h('ul', { class: 'bars', 'aria-hidden': 'true' });
  for (const m of found) {
    const fill = h('span', { class: 'bar-fill' });
    fill.style.width = `${(Number(m[2]) / max) * 100}%`;
    list.append(h('li', null, h('span', { class: 'who' }, avatar(m[1]!), h('span', null, m[1]!)), h('span', { class: 'bar-track' }, fill), h('span', { class: 'num strong' }, `$${m[2]}K`)));
  }
  return list;
}

function reportsPage(ctx: PageCtx): HTMLElement {
  const page = pageOf('reports');
  const paras = pageParas(ctx.state, 'reports');
  const period = h('select', { id: 'report-period', 'aria-label': controlOf('report-period').label }, ...(controlOf('report-period').options ?? []).map((o) => h('option', { value: o }, o)));
  period.value = ctx.state.period;
  period.addEventListener('change', () => ctx.setPeriod(period.value));
  const quarter = paras.filter((p) => p.heading === 'This quarter');
  const byRep = paras.filter((p) => p.heading === 'By rep');
  const other = ctx.state.period !== 'This quarter';
  return h(
    'div',
    { class: 'page page-reports' },
    pageHead(page.title, page.about, h('div', { class: 'select compact' }, period, icon('chevron', 16))),
    other ? h('p', { class: 'banner-note', role: 'status' }, icon('info', 16), h('span', null, `The sample has no numbers for ${ctx.state.period.toLowerCase()}. These are this quarter's.`)) : null,
    h(
      'section',
      { class: 'block', 'aria-labelledby': 'h-rq' },
      h('h2', { id: 'h-rq', class: 'block-title' }, 'This quarter'),
      h(
        'div',
        { class: 'tiles' },
        statTile('Win rate', quarter[0]?.id ?? 'R1', /^(Win rate is )(\d+%)( .*)$/, ['hide', 'value', 'note']),
        statTile('Sales cycle', quarter[1]?.id ?? 'R2', /^(The average sales cycle is )(\d+ days)( .*)$/, ['hide', 'value', 'note']),
        statTile('Forecast', quarter[2]?.id ?? 'R3', /^(Forecast for the quarter is )(\$[\d.]+[KM]?)(: )(.*)$/, ['hide', 'value', 'hide', 'note']),
      ),
    ),
    h(
      'section',
      { class: 'card', 'aria-labelledby': 'h-rep' },
      h('div', { class: 'card-head' }, h('h2', { id: 'h-rep' }, 'By rep')),
      byRep[0] ? repBars(byRep[0].text) : null,
      h('div', { class: 'rep-notes' }, ...byRep.map((p) => passage('p', p.id, null, p.text))),
    ),
  );
}

/* ---------------------------------------------------------------- */
/* Billing and Inbox                                                 */
/* ---------------------------------------------------------------- */

function billingPage(ctx: PageCtx): HTMLElement {
  const page = pageOf('billing');
  const [plan, card] = pageParas(ctx.state, 'billing');
  const planParts = plan ? split(plan.text, /^(.+?)(, )(.*)$/) : null;
  const cardParts = card ? split(card.text, /^(Payment method: )(.+?)(, .*)$/) : null;
  return h(
    'div',
    { class: 'page page-billing' },
    pageHead(page.title, page.about),
    h(
      'p',
      { class: 'banner-note policy' },
      icon('shield', 16),
      h('span', null, "Open Idiom does not read this page. Your team's policy lists Billing as never read, so nothing here is sent to a model."),
    ),
    h(
      'div',
      { class: 'cols' },
      plan
        ? h(
            'section',
            { class: 'card', 'aria-labelledby': 'h-sub' },
            h('div', { class: 'card-head' }, h('h2', { id: 'h-sub' }, plan.heading)),
            planParts
              ? passage('p', plan.id, 'plan-line', h('span', { class: 'plan-name' }, planParts[0]!), vh(planParts[1]!), h('span', { class: 'block-line' }, planParts[2]!))
              : passage('p', plan.id, null, plan.text),
          )
        : null,
      card
        ? h(
            'section',
            { class: 'card', 'aria-labelledby': 'h-pay' },
            h('div', { class: 'card-head' }, h('h2', { id: 'h-pay' }, 'Payment method')),
            h(
              'div',
              { class: 'pay' },
              h('span', { class: 'card-art', 'aria-hidden': 'true' }, icon('billing', 22)),
              cardParts ? passage('p', card.id, null, vh(cardParts[0]!), h('span', { class: 'strong' }, cardParts[1]!), cardParts[2]!) : passage('p', card.id, null, card.text),
            ),
          )
        : null,
    ),
  );
}

function inboxPage(): HTMLElement {
  return h(
    'div',
    { class: 'page page-inbox' },
    pageHead('Inbox', 'Replies from contacts and mentions from your team.'),
    h('section', { class: 'card empty' }, h('span', { class: 'empty-ic', 'aria-hidden': 'true' }, icon('inbox', 28)), h('h2', null, 'You are all caught up'), h('p', null, 'New replies and mentions show up here.')),
  );
}

export function renderPage(id: string, ctx: PageCtx): HTMLElement {
  switch (id) {
    case 'contacts':
      return contactsPage(ctx);
    case 'companies':
      return companiesPage(ctx);
    case 'deals':
      return dealsPage(ctx);
    case 'reports':
      return reportsPage(ctx);
    case 'billing':
      return billingPage(ctx);
    case 'inbox':
      return inboxPage();
    default:
      return homePage(ctx);
  }
}
