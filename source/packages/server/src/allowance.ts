/**
 * The free allowance: anonymous install tokens, daily caps per install, per network and for the
 * whole service, and what each ask cost from its real token usage. Web Crypto only, so it runs
 * wherever the handler runs.
 */
import type { CounterStore } from './store';

export const TOKEN_PREFIX = 'openidiom1';
export const INSTALL_ID = /^[A-Za-z0-9_-]{16,64}$/;

/** US dollars per million tokens. A price per million tokens is also micro-dollars per token. */
export const PRICES: Record<string, { input: number; output: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-haiku-4-5': { input: 1, output: 5 },
  'claude-sonnet-5-6': { input: 2, output: 10 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-opus-5-6': { input: 4, output: 20 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-fable-5-2': { input: 8, output: 40 },
  'claude-fable-5-1': { input: 10, output: 50 },
};
/** Any other model is priced like the dearest one here, so the cap errs on the safe side. */
export const OTHER_PRICE = { input: 10, output: 50 };
/** claude-haiku-5-5 costs five times as much for a prompt over this many tokens. */
const LONG_PROMPT = 100_000;

export function priceOf(model: string): { input: number; output: number } {
  const id = String(model ?? '').trim().toLowerCase();
  for (const [known, price] of Object.entries(PRICES)) {
    // A dated name such as claude-haiku-5-5-20261201. claude-opus-5-9 is another model than claude-opus-5.
    if (id === known || (id.startsWith(`${known}-`) && /^\d{8}$/.test(id.slice(known.length + 1)))) return price;
  }
  return OTHER_PRICE;
}

/** What one call cost, in whole micro-dollars, rounded up. */
export function costMicros(model: string, usage: { input?: number; output?: number }): number {
  const price = priceOf(model);
  const input = Math.max(0, usage.input ?? 0);
  const times = price === PRICES['claude-haiku-5-5'] && input > LONG_PROMPT ? 5 : 1;
  const raw = (input * price.input + Math.max(0, usage.output ?? 0) * price.output) * times;
  return Math.ceil(Number(raw.toFixed(6)));
}

export type AllowanceScope = 'install' | 'ip' | 'service';

export interface AllowanceState {
  remaining: number;
  /** Asks a day for one install. */
  limit: number;
  /** Next midnight UTC, ISO. */
  reset: string;
}

export type Admission = (AllowanceState & { ok: true }) | (AllowanceState & { ok: false; scope: AllowanceScope });

export interface AllowanceOptions {
  /** Signs install tokens. A long random string or 32 random bytes. Never logged. */
  secret: string | Uint8Array;
  store: CounterStore;
  /** Asks a day for one install. Default 20. */
  perInstall?: number;
  /** Asks a day from one network address. Default 60. */
  perIp?: number;
  /** Spending a day for the whole service, in US dollars. Default 5. */
  usdPerDay?: number;
  /** False is the kill switch: register and allowance plans answer 503. Default true. */
  enabled?: boolean;
  now?: () => Date;
}

export interface AllowanceService {
  readonly enabled: boolean;
  readonly perInstall: number;
  readonly perIp: number;
  readonly usdPerDay: number;
  /** A signed token for a valid install id, or null for an invalid one. Stores nothing. */
  register(install: string): Promise<string | null>;
  /** The install id the token was made for, or null when it does not verify. */
  verify(token: string): Promise<string | null>;
  /** Counts one ask when every cap has room; changes nothing when one is full. */
  admit(install: string, ip: string): Promise<Admission>;
  /** Gives back an ask that admit() counted and the model never answered. */
  refund(install: string, ip: string): Promise<void>;
  /** What is left today, without counting an ask. */
  peek(install: string, ip: string): Promise<AllowanceState>;
  /** Counts one spoken line: three for every ask a day, and no more once today's voice spending is at `usdCap`. */
  admitLine(install: string, ip: string, usdCap: number): Promise<boolean>;
  /** Adds what a spoken line cost. Kept apart from what asks cost, so a voice never uses up the answers. */
  chargeLine(micros: number): Promise<void>;
  /** Adds what an ask cost, in micro-dollars, to today's total. */
  charge(micros: number): Promise<void>;
  /** Next midnight UTC, ISO. */
  reset(): string;
}

/** An answer can speak twice, and an approval once more. */
const LINES_PER_ASK = 3;

const encoder = new TextEncoder();

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(text)) return null;
  try {
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function hmacKey(secret: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

function count(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** True when the text has the shape of an install token, whether or not it verifies. */
export function isInstallToken(token: string): boolean {
  return token.startsWith(`${TOKEN_PREFIX}.`);
}

export function createAllowance(opts: AllowanceOptions): AllowanceService {
  const secret = typeof opts.secret === 'string' ? encoder.encode(opts.secret) : new Uint8Array(opts.secret);
  if (!secret || secret.byteLength < 16) throw new Error('The allowance secret must be at least 16 bytes.');
  const now = opts.now ?? (() => new Date());
  const store = opts.store;
  const perInstall = Math.floor(count(opts.perInstall, 20));
  const perIp = Math.floor(count(opts.perIp, 60));
  const usdPerDay = count(opts.usdPerDay, 5);
  const capMicros = Math.round(usdPerDay * 1_000_000);
  const signing = hmacKey(secret);

  // The salt for network addresses is random and lives in memory for one UTC day only, so a
  // stored count can never be traced back to an address, not even by someone holding the secret.
  let salt: { day: string; key: Promise<CryptoKey> } | null = null;
  let lastDay = '';

  const dayOf = (date: Date) => date.toISOString().slice(0, 10);
  const resetOf = (date: Date) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1)).toISOString();

  async function today(): Promise<string> {
    const day = dayOf(now());
    if (day !== lastDay) {
      lastDay = day;
      await store.keepOnly(`${day}:`);
    }
    return day;
  }

  async function ipKey(day: string, ip: string): Promise<string> {
    if (!salt || salt.day !== day) {
      salt = { day, key: hmacKey(globalThis.crypto.getRandomValues(new Uint8Array(32))) };
    }
    const mac = await globalThis.crypto.subtle.sign('HMAC', await salt.key, encoder.encode(ip || 'unknown'));
    return base64url(mac).slice(0, 22);
  }

  const keys = (day: string, install: string, ip: string) => ({
    install: `${day}:install:${install}`,
    ip: `${day}:ip:${ip}`,
    usd: `${day}:usd`,
  });

  return {
    enabled: opts.enabled !== false,
    perInstall,
    perIp,
    usdPerDay,

    async register(install) {
      if (typeof install !== 'string' || !INSTALL_ID.test(install)) return null;
      const body = `${TOKEN_PREFIX}.${install}`;
      const mac = await globalThis.crypto.subtle.sign('HMAC', await signing, encoder.encode(body));
      return `${body}.${base64url(mac)}`;
    },

    async verify(token) {
      if (typeof token !== 'string') return null;
      const parts = token.split('.');
      if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX || !INSTALL_ID.test(parts[1])) return null;
      const mac = fromBase64url(parts[2]);
      if (!mac) return null;
      // subtle.verify compares in constant time.
      const ok = await globalThis.crypto.subtle.verify('HMAC', await signing, mac, encoder.encode(`${parts[0]}.${parts[1]}`));
      return ok ? parts[1] : null;
    },

    async admit(install, ip) {
      const day = await today();
      const reset = resetOf(now());
      const key = keys(day, install, await ipKey(day, ip));
      const full = (scope: AllowanceScope): Admission => ({ ok: false, scope, remaining: 0, limit: perInstall, reset });
      if ((await store.get(key.usd)) >= capMicros) return full('service');
      // Count first, then check, so two asks at the same moment cannot both take the last place.
      const asks = await store.add(key.install, 1);
      if (asks > perInstall) {
        await store.add(key.install, -1);
        return full('install');
      }
      const fromIp = await store.add(key.ip, 1);
      if (fromIp > perIp) {
        await store.add(key.ip, -1);
        await store.add(key.install, -1);
        return full('ip');
      }
      return { ok: true, remaining: Math.max(0, Math.min(perInstall - asks, perIp - fromIp)), limit: perInstall, reset };
    },

    async refund(install, ip) {
      const day = await today();
      const key = keys(day, install, await ipKey(day, ip));
      // After midnight the counted ask is already gone, so a count never goes below zero.
      for (const k of [key.install, key.ip]) if ((await store.get(k)) > 0) await store.add(k, -1);
    },

    async peek(install, ip) {
      const day = await today();
      const reset = resetOf(now());
      const key = keys(day, install, await ipKey(day, ip));
      if ((await store.get(key.usd)) >= capMicros) return { remaining: 0, limit: perInstall, reset };
      const asks = await store.get(key.install);
      const fromIp = await store.get(key.ip);
      return { remaining: Math.max(0, Math.min(perInstall - asks, perIp - fromIp)), limit: perInstall, reset };
    },

    async admitLine(install, ip, usdCap) {
      const day = await today();
      if ((await store.get(`${day}:voice-usd`)) >= Math.round(usdCap * 1_000_000)) return false;
      const mine = `${day}:line:${install}`;
      const network = `${day}:line-ip:${await ipKey(day, ip)}`;
      if ((await store.add(mine, 1)) > perInstall * LINES_PER_ASK) {
        await store.add(mine, -1);
        return false;
      }
      if ((await store.add(network, 1)) > perIp * LINES_PER_ASK) {
        await store.add(network, -1);
        await store.add(mine, -1);
        return false;
      }
      return true;
    },

    async chargeLine(micros) {
      if (micros > 0) await store.add(`${await today()}:voice-usd`, Math.ceil(micros));
    },

    async charge(micros) {
      if (!(micros > 0)) return;
      await store.add(`${await today()}:usd`, Math.ceil(micros));
    },

    reset() {
      return resetOf(now());
    },
  };
}
