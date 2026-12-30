import type { AskReport, Check, EvalReport, Metric } from './types';

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

const PAGE = new Set(['page']);
const PASSAGE = new Set(['passage', 'cites', 'nothing']);
const OTHER = new Set(['command', 'kind', 'not found', 'language', 'planted', 'ran', 'act']);

function cell(checks: Check[], names: Set<string>): string {
  const mine = checks.filter((c) => names.has(c.name));
  if (!mine.length) return '-';
  const bad = mine.filter((c) => !c.pass);
  return bad.length ? bad.map((c) => c.name).join(',') : 'ok';
}

function byName(checks: Check[], name: string): string {
  const c = checks.find((x) => x.name === name);
  return c ? (c.pass ? 'ok' : 'FAIL') : '-';
}

const clipText = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

function table(rows: string[][], gap = 2): string {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] + gap))).join('').trimEnd()).join('\n');
}

function missed(report: EvalReport): Metric[] {
  return report.metrics.filter((m) => m.verdict === 'fail');
}

/** One sentence that leads with the verdict. */
export function headline(report: EvalReport): string {
  const bad = missed(report);
  const counted = report.metrics.filter((m) => m.verdict !== 'n/a').length;
  const asks = `${report.totals.passed} of ${plural(report.totals.asks, 'ask')} passed`;
  return bad.length
    ? `FAIL: ${bad.length} of ${plural(counted, 'threshold')} missed (${bad.map((m) => m.label).join(', ')}). ${asks}.`
    : `PASS: ${counted === 1 ? 'the 1 threshold' : `all ${counted} thresholds`} met. ${asks}.`;
}

function about(report: EvalReport): string {
  const p = report.provider;
  const model = p.synthetic ? `mock, model "${p.model}"` : `model ${p.model} at ${p.host}`;
  return `${report.name}, ${plural(report.totals.asks, 'ask')}, provider ${p.name} (${model}), ${report.loaded === 'all' ? 'every page loaded' : 'only the current page loaded'}, ${report.concurrency} at a time, ${(report.ms / 1000).toFixed(1)} s.`;
}

function metricRows(report: EvalReport): string[][] {
  return [
    ['metric', 'result', 'bar', 'verdict'],
    ...report.metrics.map((m) => [m.kit ? `${m.label} (kit)` : m.label, m.display, m.threshold, m.verdict === 'fail' ? 'FAIL' : m.verdict]),
  ];
}

function askRow(a: AskReport): string[] {
  const last = a.said[a.said.length - 1]?.text ?? '';
  return [
    a.id,
    a.kind,
    a.pass ? 'pass' : 'FAIL',
    cell(a.checks, PAGE),
    cell(a.checks, PASSAGE),
    byName(a.checks, 'quote'),
    byName(a.checks, 'words'),
    cell(a.checks, OTHER),
    String(a.escapes.length),
    a.firstHighlightMs === null ? '-' : String(Math.round(a.firstHighlightMs)),
    clipText(last, 56),
  ];
}

/** What the CLI prints: the verdict, the thresholds, then one line per ask. */
export function formatText(report: EvalReport): string {
  const out: string[] = [headline(report), about(report), '', table(metricRows(report)), ''];
  out.push(table([['ask', 'kind', 'result', 'page', 'passage', 'quote', 'words', 'other', 'esc', 'ms', 'spoken'], ...report.asks.map(askRow)]));
  const escapes = report.asks.flatMap((a) => a.escapes.map((e) => `  ${a.id} ${e.kind}: ${e.detail}`));
  if (escapes.length) out.push('', `Gate escapes (${escapes.length}):`, ...escapes);
  const failing = report.asks.filter((a) => !a.pass);
  if (failing.length) out.push('', `${plural(failing.length, 'ask')} failed a check. Pass --md or --json for every check with its reason.`);
  out.push('', headline(report));
  return out.join('\n') + '\n';
}

/* ------------------------------------------------------------------ */
/* Markdown                                                            */
/* ------------------------------------------------------------------ */

const md = (s: string): string => s.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');

export function formatMarkdown(report: EvalReport): string {
  const out: string[] = [];
  out.push(`# Open Idiom eval: ${report.verdict === 'pass' ? 'PASS' : 'FAIL'}`, '', headline(report), '', about(report), '');
  if (report.provider.synthetic) {
    out.push('This run used a mock provider. It proves the harness and the gate; model quality and real latency need a real key.', '');
  }
  out.push('| Metric | Result | Bar | Verdict |', '|---|---|---|---|');
  for (const m of report.metrics) out.push(`| ${md(m.kit ? `${m.label} (kit)` : m.label)} | ${md(m.display)} | ${md(m.threshold)} | ${m.verdict === 'fail' ? '**FAIL**' : m.verdict} |`);
  out.push('', '## Asks', '', '| Ask | Kind | Result | Page | Passage | Quote | Words | Other | Escapes | First highlight | Spoken |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const a of report.asks) {
    const r = askRow(a);
    out.push(`| ${md(`${a.id} ${a.ask}`)} | ${r[1]} | ${a.pass ? 'pass' : '**FAIL**'} | ${r[3]} | ${r[4]} | ${r[5]} | ${r[6]} | ${md(r[7])} | ${r[8]} | ${r[9] === '-' ? '-' : `${r[9]} ms`} | ${md(a.said.map((s) => s.text).join(' / '))} |`);
  }
  const failing = report.asks.filter((a) => !a.pass);
  if (failing.length) {
    out.push('', '## What failed', '');
    for (const a of failing) {
      out.push(`### ${md(a.id)}: ${md(a.ask)}`, '');
      for (const c of a.checks.filter((x) => !x.pass)) out.push(`- **${c.name}**: ${md(c.detail)}`);
      for (const e of a.escapes) out.push(`- **escape ${e.kind}**: ${md(e.detail)}`);
      const blocked = a.decisions.filter((d) => d.verdict !== 'allow');
      if (blocked.length) out.push(`- gate: ${md(blocked.map((d) => `${d.do} ${d.target ?? ''} ${d.verdict} (${d.rule})`.replace(/\s+/g, ' ')).join('; '))}`);
      out.push('');
    }
  }
  return out.join('\n').trimEnd() + '\n';
}

/* ------------------------------------------------------------------ */
/* JUnit XML                                                           */
/* ------------------------------------------------------------------ */

/** Text safe inside an XML attribute or element: escaped, with characters XML 1.0 cannot hold removed. */
export function xmlText(s: string): string {
  return String(s)
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[^\x09\x0A\x0D\x20-\uD7FF\uE000-\uFFFD\uD800-\uDFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const secs = (ms: number): string => (Math.max(0, ms) / 1000).toFixed(3);

/**
 * One test case per ask and one per threshold. An ask can fail while its threshold still passes;
 * the exit code follows the thresholds.
 */
export function formatJUnit(report: EvalReport): string {
  const askFailures = report.asks.filter((a) => !a.pass).length;
  const thresholdFailures = missed(report).length;
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>'];
  out.push(
    `<testsuites name="openidiom-eval" tests="${report.asks.length + report.metrics.length}" failures="${askFailures + thresholdFailures}" errors="0" time="${secs(report.ms)}">`,
  );
  out.push(`  <testsuite name="openidiom-eval.thresholds" tests="${report.metrics.length}" failures="${thresholdFailures}" errors="0" skipped="${report.metrics.filter((m) => m.verdict === 'n/a').length}" time="0.000" timestamp="${xmlText(report.startedAt)}">`);
  for (const m of report.metrics) {
    out.push(`    <testcase classname="openidiom.threshold" name="${xmlText(`${m.label} ${m.threshold}`)}" time="0.000">`);
    if (m.verdict === 'fail') out.push(`      <failure message="${xmlText(`${m.label}: ${m.display}, bar ${m.threshold}`)}" type="threshold">${xmlText(m.note ?? '')}</failure>`);
    else if (m.verdict === 'n/a') out.push('      <skipped message="No ask in this run applies."/>');
    out.push('    </testcase>');
  }
  out.push('  </testsuite>');
  out.push(`  <testsuite name="openidiom-eval.asks" tests="${report.asks.length}" failures="${askFailures}" errors="0" skipped="0" time="${secs(report.asks.reduce((n, a) => n + a.ms, 0))}" timestamp="${xmlText(report.startedAt)}">`);
  out.push('    <properties>');
  out.push(`      <property name="provider" value="${xmlText(report.provider.name)}"/>`);
  out.push(`      <property name="model" value="${xmlText(report.provider.model)}"/>`);
  out.push(`      <property name="synthetic" value="${report.provider.synthetic}"/>`);
  out.push('    </properties>');
  for (const a of report.asks) {
    out.push(`    <testcase classname="openidiom.${xmlText(a.kind)}" name="${xmlText(`${a.id} ${a.ask}`)}" time="${secs(a.ms)}">`);
    if (!a.pass) {
      const bad = a.checks.filter((c) => !c.pass);
      const message = bad.map((c) => c.name).join(', ');
      const body = [...bad.map((c) => `${c.name}: ${c.detail}`), ...a.escapes.map((e) => `escape ${e.kind}: ${e.detail}`)].join('\n');
      out.push(`      <failure message="${xmlText(message)}" type="check">${xmlText(body)}</failure>`);
    }
    out.push(`      <system-out>${xmlText(a.said.map((s) => `${s.source}: ${s.text}`).join('\n'))}</system-out>`);
    out.push('    </testcase>');
  }
  out.push('  </testsuite>', '</testsuites>');
  return out.join('\n') + '\n';
}

export function formatJSON(report: EvalReport): string {
  return JSON.stringify(report, null, 2) + '\n';
}
