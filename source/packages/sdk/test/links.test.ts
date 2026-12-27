import { describe, expect, it } from 'vitest';
import { linkAction } from '../src/web/links';

const link = (href: string, attrs: Record<string, string> = {}): Element => {
  const all: Record<string, string> = { href, ...attrs };
  return { getAttribute: (n: string) => all[n] ?? null, hasAttribute: (n: string) => n in all } as unknown as Element;
};
const kind = (href: string, attrs?: Record<string, string>) => linkAction(link(href, attrs), 'https://app.example/home');

describe('linkAction', () => {
  it.each([
    ['/api/results/8?format=csv', 'file'],
    ['/reports?export=1', 'file'],
    ['/reports/2026.xlsx', 'file'],
    ['/orders/export', 'file'],
    ['/files/8/download', 'file'],
    ['/api/orders/8/cancel', 'action'],
  ])('%s is an action', (href, what) => expect(kind(href)).toBe(what));

  it.each([
    '/results/8', '/en/download', '/api', '/api/fs.html', '/en-US/docs/Web/API/Fetch_API', '/blob/main/package.json',
    '/reports?format=long', '/exports', '/logout', '#top', 'mailto:a@app.example',
  ])('%s is not', (href) => expect(kind(href)).toBeNull());

  it('lets the app settle it on the link itself', () => {
    expect(kind('/api/guide', { 'data-openidiom-link': 'page' })).toBeNull();
    expect(kind('/archive/all', { 'data-openidiom-link': 'action' })).toBe('action');
    expect(kind('/anything', { download: '' })).toBe('file');
  });
});
