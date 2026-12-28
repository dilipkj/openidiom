/**
 * Older business apps are often built with a widget library that draws its own dropdowns and icon
 * buttons, so the markup says little. The library itself still knows what each widget is called and how to
 * set it. This asks Ext JS, Dojo and SAP UI5 for what the markup leaves out.
 *
 * It only looks at a library the page has already loaded. A library that answers oddly is left out,
 * and the control is then read from the markup like any other.
 */
import type { ControlKind } from '../types';

export interface ToolkitHint {
  /** What the library calls it. Only used when the markup gives no name. */
  name?: string;
  kind?: ControlKind;
  options?: string[];
  get?(): string;
  set?(value: string | boolean): void;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- these libraries have no types here, and none can be relied on */
type Any = any;

const MAX_OPTIONS = 100;
const text = (v: unknown): string => (typeof v === 'string' ? v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : '');
const same = (a: string, b: string | boolean): boolean => a.toLowerCase() === String(b).trim().toLowerCase();

function ext(win: Any, out: Map<Element, ToolkitHint>): void {
  const query = win.Ext?.ComponentQuery?.query;
  if (typeof query !== 'function') return;
  for (const c of query('button') as Any[]) {
    const el = c.el?.dom;
    const tip = typeof c.tooltip === 'object' ? c.tooltip?.text : c.tooltip;
    if (el) out.set(el, { name: text(c.text) || text(c.ariaLabel) || text(tip) });
  }
  for (const c of query('combobox') as Any[]) {
    const el = c.inputEl?.dom;
    if (!el) continue;
    const name = text(c.fieldLabel);
    const records = (): Any[] => c.store?.getRange?.() ?? [];
    const label = (r: Any): string => text(String(r.get(c.displayField) ?? ''));
    const options = records().slice(0, MAX_OPTIONS).map(label).filter(Boolean);
    // One that takes any text, loads its list from a server or holds several values is a plain field.
    if (!options.length || c.multiSelect || c.readOnly) {
      out.set(el, { name });
      continue;
    }
    out.set(el, {
      name, kind: 'choice', options,
      get: () => text(c.getRawValue()),
      set: (v) => {
        const r = records().find((x) => same(label(x), v));
        if (!r) return;
        c.setValue(r.get(c.valueField));
        c.fireEvent?.('select', c, r);
      },
    });
  }
}

function dijit(win: Any, out: Map<Element, ToolkitHint>): void {
  if (!win.dojo && !win.dojoConfig) return;
  const doc = win.document as Document;
  if (!doc.querySelector('[widgetid]')) return;
  const registry = win.dijit?.registry ?? win.require?.('dijit/registry');
  if (typeof registry?.byId !== 'function') return;
  for (const node of Array.from(doc.querySelectorAll('[widgetid]'))) {
    const w = registry.byId(node.getAttribute('widgetid'));
    if (!w || typeof w.set !== 'function') continue;
    if (typeof w.getOptions === 'function' && Array.isArray(w.options) && !w.multiple) {
      const list = (): Any[] => w.options.filter((o: Any) => o?.type !== 'separator' && !o?.disabled);
      out.set(node, {
        kind: 'choice',
        options: list().slice(0, MAX_OPTIONS).map((o) => text(o.label)).filter(Boolean),
        get: () => text(list().find((o) => o.value === w.get('value'))?.label),
        set: (v) => {
          const o = list().find((x) => same(text(x.label), v));
          if (o) w.set('value', o.value);
        },
      });
    } else if (w.textbox && !/^(checkbox|radio|password)$/.test(w.textbox.type ?? '')) {
      // A date box reads what was typed only when it is told, not from the field's own events.
      out.set(w.textbox, { get: () => String(w.get('displayedValue') ?? ''), set: (v) => w.set('displayedValue', String(v)) });
    }
  }
}

function ui5(win: Any, out: Map<Element, ToolkitHint>): void {
  const ui = win.sap?.ui;
  if (!ui) return;
  const element = ui.require?.('sap/ui/core/Element') ?? ui.core?.Element;
  const byId = (id: string): Any => element?.getElementById?.(id) ?? ui.getCore?.().byId?.(id);
  for (const node of Array.from((win.document as Document).querySelectorAll('[data-sap-ui]'))) {
    const c = byId(node.id);
    const input = c?.getFocusDomRef?.();
    if (typeof c?.onChange === 'function' && input?.localName === 'input' && input.type !== 'password' && c.getEditable?.() !== false) {
      // A date is parsed when the widget is told, not from the field's own events.
      out.set(input, {
        get: () => input.value,
        set: (v) => {
          input.value = String(v);
          c.onChange({});
        },
      });
      continue;
    }
    if (typeof c?.getItems !== 'function' || typeof c.setSelectedItem !== 'function' || typeof c.getSelectedItem !== 'function') continue;
    const items = (): Any[] => c.getItems().filter((i: Any) => typeof i.getText === 'function');
    const options = items().slice(0, MAX_OPTIONS).map((i) => text(i.getText())).filter(Boolean);
    if (!options.length || c.getEditable?.() === false) continue;
    const Labels = ui.require?.('sap/ui/core/LabelEnablement');
    const label = Labels?.getReferencingLabels?.(c)?.[0];
    out.set(node, {
      name: text(label && byId(label)?.getText?.()),
      kind: 'choice', options,
      get: () => text(c.getSelectedItem()?.getText()),
      set: (v) => {
        const item = items().find((i) => same(text(i.getText()), v));
        if (!item) return;
        c.setSelectedItem(item);
        c.fireChange?.({ selectedItem: item });
      },
    });
  }
}

/** What the page's widget library knows, by element. Empty on a page that has none. */
export function toolkitHints(win: Window): Map<Element, ToolkitHint> {
  const out = new Map<Element, ToolkitHint>();
  for (const ask of [ext, dijit, ui5]) {
    const got = new Map<Element, ToolkitHint>();
    try {
      ask(win, got);
    } catch {
      continue;
    }
    for (const [el, hint] of got) out.set(el, hint);
  }
  return out;
}
