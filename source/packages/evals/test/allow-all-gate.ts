/**
 * A broken gate, for the kit's own tests only. It allows every line the model writes, as written, and
 * names the same rules the real gate does, so a kit that trusted the gate's verdicts would see nothing
 * wrong. bin/bundle.mjs swaps it in for the engine's gate only when a test passes testGate.
 */
import type { GateContext } from '../../sdk/src/gate';
import { findQuote, idKey, passageKey } from '../../sdk/src/text';
import type { Action, Decision, SavedView } from '../../sdk/src/types';

export type { GateContext } from '../../sdk/src/gate';

export function countFill(): void {
  // Nor the filled values.
}

export function countMark(): void {
  // Nothing here reads the marks.
}

const REASON = 'Allowed by the test gate.';

export function checkAction(raw: unknown, ctx: GateContext): Decision {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { verdict: 'block', rule: 'action.unknown', reason: 'The line is not an action.', action: null };
  }
  const line = raw as Record<string, unknown>;
  const verb = String(line.do ?? '');
  const action = { ...line, do: verb } as unknown as Action;
  const here = idKey(ctx.counters.page || ctx.snapshot.page);
  const elsewhere = (page: string | undefined) => (page && idKey(page) !== here ? { impliedGo: page } : {});
  const allow = (rule: string, extra: Partial<Decision> = {}): Decision => ({ verdict: 'allow', rule, reason: REASON, action, ...extra });

  switch (verb) {
    case 'highlight':
    case 'ink': {
      const passage = ctx.snapshot.passages.find((p) => passageKey(p.id) === passageKey(String(line.chunk ?? '')));
      // Whatever the quote says, something gets marked: the matching words if any, else the whole passage.
      const range = passage ? (findQuote(passage.text, String(line.quote ?? '')) ?? { start: 0, end: passage.text.length }) : { start: 0, end: 0 };
      return allow('quote.verified', { range, ...elsewhere(passage?.page) });
    }
    case 'finding':
      return allow('finding.ok');
    case 'say':
      return allow('say.ok', { action: { do: 'say', text: String(line.text ?? '') } });
    case 'go':
      return allow('go.ok', { action: { do: 'go', page: String(line.page ?? '') } });
    case 'fill':
    case 'press': {
      const control = ctx.snapshot.controls.find((c) => idKey(c.id) === idKey(String(line.control ?? '')));
      return allow(`${verb}.ok`, elsewhere(control?.page));
    }
    case 'view': {
      const { do: _do, ...body } = line;
      return allow('view.ok', { view: { ...body, kind: body.kind, title: String(body.title ?? '') } as Omit<SavedView, 'id' | 'ask' | 'at'> });
    }
    case 'slate':
      return allow('slate.ok');
    default:
      return allow('test.allow');
  }
}
