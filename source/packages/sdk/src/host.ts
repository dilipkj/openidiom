/**
 * What the engine asks of the program that runs it, beyond the JavaScript language. A bare engine, like
 * JavaScriptCore inside a native app, has none of these, and an ask still has to work there.
 */

/** The part of AbortController an ask uses. Hosts without one get a stand-in, so a provider can still hear a stop. */
export function createStop(): AbortController {
  if (typeof AbortController === 'function') return new AbortController();
  const waiting = new Set<() => void>();
  const signal = {
    aborted: false,
    reason: undefined as unknown,
    addEventListener(type: string, fn: () => void) {
      if (type === 'abort') waiting.add(fn);
    },
    removeEventListener(_type: string, fn: () => void) {
      waiting.delete(fn);
    },
  };
  return {
    signal,
    abort(reason: unknown = new Error('The ask was stopped.')) {
      if (signal.aborted) return;
      signal.aborted = true;
      signal.reason = reason;
      const all = [...waiting];
      waiting.clear();
      for (const fn of all) {
        try {
          fn();
        } catch {
          /* one listener must not keep the others from hearing it */
        }
      }
    },
  } as unknown as AbortController;
}

export const hasTimers = (): boolean => typeof setTimeout === 'function';

/** What the trail is missing here, in words, or null when it can be written. */
export function trailNeeds(): string | null {
  const missing = [
    ...(typeof globalThis.crypto?.subtle?.digest === 'function' ? [] : ['crypto.subtle']),
    ...(typeof TextEncoder === 'function' ? [] : ['TextEncoder']),
  ];
  return missing.length ? missing.join(' and ') : null;
}

/**
 * The path of an address, as `new URL(url, base).pathname` gives it, for hosts that have no URL. A page is kept from the
 * model by its path too, so this may never come back empty just because the host is bare.
 */
export function plainPath(url: string): string {
  const s = url.trim().replace(/[\t\n\r]/g, '').replace(/[?#].*$/s, '').replace(/\\/g, '/');
  const rest = s.replace(/^[a-z][a-z0-9+.-]*:(?=\/\/)/i, '').replace(/^\/\/[^/]*/, '');
  const out: string[] = [];
  const parts = rest.replace(/^\//, '').split('/');
  parts.forEach((part, i) => {
    const dots = part.replace(/%2e/gi, '.');
    if (dots === '..') out.pop();
    else if (dots !== '.') out.push(part);
    if ((dots === '..' || dots === '.') && i === parts.length - 1) out.push('');
  });
  try {
    return `/${encodeURI(out.join('/')).replace(/%25/g, '%').replace(/%5B/g, '[').replace(/%5D/g, ']')}`;
  } catch {
    return `/${out.join('/')}`;
  }
}

/** The parts of an address the policy looks at. */
export type Address = Pick<URL, 'href' | 'origin' | 'pathname' | 'search' | 'hash'>;

/** `new URL(url, base)`, or a plain reading of http(s) addresses where the host has no URL. Throws on what it cannot read, as URL does. */
export function readAddress(url: string, base?: string): Address {
  if (typeof URL === 'function') return base ? new URL(url, base) : new URL(url);
  const s = url.trim().replace(/[\t\n\r]/g, '').replace(/^[^?#]*/, (m) => m.replace(/\\/g, '/'));
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s)?.[1]?.toLowerCase();
  // Another scheme belongs to no site, which the policy reads as somewhere else.
  if (scheme && scheme !== 'http' && scheme !== 'https') return { href: s, origin: 'null', pathname: plainPath(s), search: '', hash: '' };
  const from = base ? readAddress(base) : null;
  if (!scheme && !from) throw new TypeError(`Not an address: ${url}`);
  const site = scheme ? /^[a-z]+:\/*([^/?#]*)(.*)$/is.exec(s)! : /^\/\/+([^/?#]*)(.*)$/s.exec(s);
  const kind = scheme ?? from!.origin.split(':')[0]!;
  const rest = site ? site[2]! : s;
  const host = site ? site[1]!.replace(/^.*@/, '').toLowerCase().replace(kind === 'https' ? /:443$/ : /:80$/, '') : '';
  if (site && !host) throw new TypeError(`Not an address: ${url}`);
  const origin = site ? `${kind}://${host}` : from!.origin;
  const [, path = '', search = '', hash = ''] = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(rest)!;
  const pathname = site || path.startsWith('/') ? plainPath(`/${path.replace(/^\//, '')}`) : path ? plainPath(from!.pathname.replace(/[^/]*$/, '') + path) : from!.pathname;
  const query = search || (!site && !path ? from!.search : '');
  return { href: `${origin}${pathname}${query}${hash}`, origin, pathname, search: query === '?' ? '' : query, hash: hash === '#' ? '' : hash };
}
