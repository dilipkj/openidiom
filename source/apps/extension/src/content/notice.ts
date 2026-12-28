/**
 * A short line above the pill with at most one button, for the few things the pill cannot say on its own:
 * free asks used up, a side panel Chrome would not open, a model that is not ready.
 */
import type { Box } from '../../../../packages/sdk/src/types';
import type { NoticeAction } from '../shared/messages';

const CSS = `
:host{all:initial!important;position:fixed!important;z-index:2147483001!important;left:0!important;right:0!important;top:auto!important;bottom:var(--sx-bottom,84px)!important;margin:0 auto!important;width:fit-content!important;max-width:calc(100vw - 24px)!important;display:block!important;pointer-events:none!important}
:host([hidden]){display:none!important}
.n{--ink:#191916;--sur:#FFFFFF;--line:#DFE3E9;--mut:#606A79;--acc:var(--openidiom-accent,#2846C6);pointer-events:auto;display:flex;align-items:center;gap:10px;padding:8px 8px 8px 16px;border:1px solid var(--line);border-radius:18px;background:var(--sur);color:var(--ink);font:500 14px/1.4 "DM Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;box-shadow:0 1px 2px rgba(20,22,31,.07),0 16px 36px -16px rgba(20,22,31,.34);animation:rise .22s cubic-bezier(.2,.8,.2,1)}
@media (prefers-color-scheme:dark){.n{--ink:#FCFBF7;--sur:#22221E;--line:#3A3A34;--mut:#B0B0A6;--acc:var(--openidiom-reverse,#95B1FF)}}
.t{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}
button{appearance:none;margin:0;border:0;font:inherit;cursor:pointer;min-height:36px;border-radius:18px}
.go{padding:0 16px;background:var(--ink);color:var(--sur);font-weight:600;white-space:nowrap}
.x{width:36px;min-width:36px;background:none;color:var(--mut);font-size:20px;line-height:1}
.x:hover{color:var(--ink)}
button:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
@keyframes rise{from{opacity:0;transform:translateY(6px)}}
@media (prefers-reduced-motion:reduce){.n{animation:none}}
`;

export class Notice {
  readonly host: HTMLElement;
  private readonly text: HTMLElement;
  private readonly go: HTMLButtonElement;
  private action: NoticeAction | null = null;

  constructor(onAction: (action: NoticeAction) => void, isTrusted: (e: Event) => boolean) {
    this.host = document.createElement('div');
    this.host.setAttribute('data-openidiom-ui', '');
    this.host.setAttribute('data-openidiom-notice', '');
    this.host.hidden = true;
    const root = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    const box = document.createElement('div');
    box.className = 'n';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    this.text = document.createElement('span');
    this.text.className = 't';
    this.go = document.createElement('button');
    this.go.type = 'button';
    this.go.className = 'go';
    this.go.addEventListener('click', (e) => {
      if (!isTrusted(e) || !this.action) return;
      const action = this.action;
      this.hide();
      onAction(action);
    });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'x';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Dismiss this message');
    close.addEventListener('click', () => this.hide());
    box.append(this.text, this.go, close);
    root.append(style, box);
    (document.body ?? document.documentElement).append(this.host);
  }

  show(text: string, action?: NoticeAction): void {
    this.text.textContent = text;
    this.action = action ?? null;
    this.go.hidden = !action;
    this.go.textContent = action?.label ?? '';
    this.host.hidden = false;
  }

  hide(): void {
    this.host.hidden = true;
    this.action = null;
  }

  /** Sits just above the pill, wherever the pill is. */
  place(pill: Box | null): void {
    if (!pill || !(pill.h > 0)) return;
    const bottom = Math.min(window.innerHeight - 60, Math.max(12, Math.round(window.innerHeight - pill.y + 8)));
    // A custom property, because the shadow root's own !important rules outrank an inline !important.
    this.host.style.setProperty('--sx-bottom', `${bottom}px`);
  }

  get shown(): boolean {
    return !this.host.hidden;
  }

  destroy(): void {
    this.host.remove();
  }
}
