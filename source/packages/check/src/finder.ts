/**
 * What the check runs inside the page to list its controls: the SDK's own finder, so the report says what
 * Open Idiom would find. scripts/build-finder.mjs turns this into finder.generated.ts, the text that is sent.
 */
import { surveyControls } from '../../sdk/src/web/discover';
import type { ControlMap, MapBox } from './map';

/** Where it is on the whole page, also when it sits in a frame. */
function boxOf(el: Element): MapBox {
  const r = el.getBoundingClientRect();
  let x = r.left;
  let y = r.top;
  let view = el.ownerDocument.defaultView;
  while (view && view !== window) {
    const f = view.frameElement;
    if (!f) break;
    const at = f.getBoundingClientRect();
    x += at.left + f.clientLeft;
    y += at.top + f.clientTop;
    view = f.ownerDocument.defaultView;
  }
  return { x: Math.round(x + scrollX), y: Math.round(y + scrollY), width: Math.round(r.width), height: Math.round(r.height) };
}

export function map(): ControlMap {
  // Open Idiom answers this when it is on the page: what its app settled already.
  const settled: { offLimits: string[]; els: Element[]; names: Record<string, string> } = { offLimits: [], els: [], names: {} };
  document.dispatchEvent(new CustomEvent('openidiom:map', { detail: settled }));
  const seen = surveyControls({ page: 'here', max: 200, offLimits: settled.offLimits, names: settled.names });
  const gaps = seen.gaps.filter((g) => !settled.els.includes(g.el));
  const usable = seen.controls.length + seen.gaps.length - gaps.length;
  return {
    usable,
    total: usable + gaps.length,
    named: seen.controls.map((c) => ({ kind: c.kind, label: c.label, box: boxOf(c.el as Element), ...(seen.guessed.includes(c) ? { guess: true } : {}) })),
    gaps: gaps.map(({ el, ...g }) => ({ ...g, box: boxOf(el) })),
    frames: seen.frames,
  };
}
