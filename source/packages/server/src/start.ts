/**
 * Reads the environment and starts the server. main.ts is the program that calls this; tests call it
 * directly. Every setting is listed in docs/SERVER.md. The model key is read by the Claude SDK itself
 * from ANTHROPIC_API_KEY: this file only checks that one is there, and never reads or prints it. The voice
 * key goes from ELEVENLABS_API_KEY to the voice service's client and is never printed either.
 * Not exported from index.ts, because it needs Node.
 */
import { withOldNames } from './old-names';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createActivity, MIN_PASSWORD } from './activity';
import type { Activity } from './activity';
import { activityFile } from './activity-file';
import { createAllowance } from './allowance';
import type { AllowanceService } from './allowance';
import { createOpenIdiomConnector, withConnector } from './connector';
import type { Connector } from './connector';
import { createOpenIdiomHandler } from './handler';
import type { Authorize } from './handler';
import { serveNode } from './node';
import type { NodeServer } from './node';
import { createShares, shareFiles } from './shares';
import type { Shares } from './shares';
import { elevenLabs } from './speech';
import { withStatic } from './static';
import { fileStore } from './store';
import type { CounterStore } from './store';

type Env = Record<string, string | undefined>;

export interface Started {
  node: NodeServer;
  store?: CounterStore;
  stop(): Promise<void>;
}

/** A setting that is missing or wrong. Its message names the variable and says what it must be. */
export class ConfigError extends Error {}

function flag(env: Env, name: string): boolean {
  const value = (env[name] ?? '').trim().toLowerCase();
  if (!value || value === 'false' || value === '0' || value === 'no' || value === 'off') return false;
  if (value === 'true' || value === '1' || value === 'yes' || value === 'on') return true;
  throw new ConfigError(`${name} must be true or false.`);
}

function amount(env: Env, name: string, fallback: number): number {
  const raw = (env[name] ?? '').trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new ConfigError(`${name} must be a number of 0 or more.`);
  return value;
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
}

/** Compares in time that does not depend on where the texts differ. */
function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** OPENIDIOM_TOKEN_SECRET, or a secret made once and kept in OPENIDIOM_DATA_DIR/secret, readable by this user only. */
async function tokenSecret(env: Env, dataDir: string): Promise<string> {
  const given = (env.OPENIDIOM_TOKEN_SECRET ?? '').trim();
  if (given) {
    if (given.length < 32) throw new ConfigError('OPENIDIOM_TOKEN_SECRET must be at least 32 characters.');
    return given;
  }
  const file = join(dataDir, 'secret');
  await mkdir(dataDir, { recursive: true });
  try {
    await writeFile(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  } catch (err) {
    if ((err as { code?: string }).code !== 'EEXIST') throw err;
  }
  await chmod(file, 0o600).catch(() => undefined);
  const secret = (await readFile(file, 'utf8')).trim();
  if (secret.length < 32) throw new ConfigError(`${file} holds a secret that is too short. Delete it to make a new one.`);
  return secret;
}

/** connector.json: what the app is called, one line about it, and the hosts its page calls. */
function connectorAbout(text: string | undefined): { name?: string; about?: string; connectDomains?: string[] } {
  if (!text) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError('connector.json is not JSON.');
  }
  const { name, about, connectDomains } = (raw ?? {}) as Record<string, unknown>;
  const hosts = Array.isArray(connectDomains) ? connectDomains.filter((d): d is string => typeof d === 'string') : undefined;
  if (hosts?.some((d) => !/^(https|wss):\/\/[^/\s]+$/.test(d))) throw new ConfigError('connectDomains in connector.json must be origins, such as https://api.example.com.');
  return { name: typeof name === 'string' ? name : undefined, about: typeof about === 'string' ? about : undefined, connectDomains: hosts };
}

export async function startFromEnv(env: Env = process.env, log: (line: string) => void = console.log): Promise<Started> {
  env = withOldNames(env);
  const host = (env.OPENIDIOM_HOST ?? '').trim() || '127.0.0.1';
  const port = amount(env, 'OPENIDIOM_PORT', amount(env, 'PORT', 8787));
  const model = (env.OPENIDIOM_MODEL ?? '').trim() || undefined;
  const origins = (env.OPENIDIOM_ALLOWED_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);

  let policy: string | undefined;
  const policyFile = (env.OPENIDIOM_POLICY ?? '').trim();
  if (policyFile) {
    try {
      policy = await readFile(policyFile, 'utf8');
    } catch {
      throw new ConfigError(`OPENIDIOM_POLICY names a file that cannot be read: ${policyFile}`);
    }
  }

  const tokens = (env.OPENIDIOM_AUTH_TOKENS ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  if (tokens.some((t) => t.length < 24)) throw new ConfigError('Each OPENIDIOM_AUTH_TOKENS entry must be at least 24 characters.');
  const open = flag(env, 'OPENIDIOM_OPEN') || isLoopback(host);
  // Plans without an install token: a team token when tokens are set, else anyone on a loopback
  // address or with OPENIDIOM_OPEN=true, else nobody. A server on a public address is never open by accident.
  const authorize: Authorize = (req) => {
    if (tokens.length) {
      const match = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.get('authorization') ?? '');
      if (!match) return false;
      return tokens.some((token) => sameText(token, match[1]));
    }
    return open;
  };

  let allowance: AllowanceService | undefined;
  let store: CounterStore | undefined;
  const allowanceOn = flag(env, 'OPENIDIOM_ALLOWANCE_ENABLED');
  if (allowanceOn) {
    const dataDir = resolve((env.OPENIDIOM_DATA_DIR ?? '').trim() || 'data');
    store = await fileStore(join(dataDir, 'counters.json'));
    allowance = createAllowance({
      secret: await tokenSecret(env, dataDir),
      store,
      perInstall: amount(env, 'OPENIDIOM_DAILY_ASKS', 20),
      perIp: amount(env, 'OPENIDIOM_DAILY_ASKS_PER_IP', 60),
      usdPerDay: amount(env, 'OPENIDIOM_DAILY_USD_CAP', 5),
    });
  }

  const voiceKey = (env.ELEVENLABS_API_KEY ?? '').trim();
  const voiceId = (env.OPENIDIOM_VOICE_ID ?? '').trim();
  // The voice is an extra: a half-finished setting leaves it off, and answers keep working.
  if (Boolean(voiceKey) !== Boolean(voiceId)) log('The voice is off: it needs both ELEVENLABS_API_KEY and OPENIDIOM_VOICE_ID.');
  if (voiceId && !/^[A-Za-z0-9]{8,64}$/.test(voiceId)) throw new ConfigError('OPENIDIOM_VOICE_ID must be an ElevenLabs voice id: 8 to 64 letters and digits.');
  const speech = voiceKey && voiceId ? elevenLabs({ apiKey: voiceKey, voice: voiceId, model: (env.OPENIDIOM_VOICE_MODEL ?? '').trim() || undefined }) : undefined;

  let shares: Shares | undefined;
  if (flag(env, 'OPENIDIOM_SHARES')) {
    const longest = amount(env, 'OPENIDIOM_SHARE_MAX_DAYS', 30);
    if (longest < 1) throw new ConfigError('OPENIDIOM_SHARE_MAX_DAYS must be 1 or more.');
    const dataDir = resolve((env.OPENIDIOM_DATA_DIR ?? '').trim() || 'data');
    shares = createShares({
      store: await shareFiles(join(dataDir, 'shares')),
      days: [1, 7, 30].filter((d) => d < longest).concat(longest),
      perDay: amount(env, 'OPENIDIOM_DAILY_SHARES_PER_IP', 20),
    });
  }

  let activity: Activity | undefined;
  const password = env.OPENIDIOM_ADMIN_PASSWORD ?? '';
  if (password) {
    if (password.length < MIN_PASSWORD) throw new ConfigError(`OPENIDIOM_ADMIN_PASSWORD must be at least ${MIN_PASSWORD} characters.`);
    const days = amount(env, 'OPENIDIOM_ACTIVITY_DAYS', 7);
    if (days < 1) throw new ConfigError('OPENIDIOM_ACTIVITY_DAYS must be 1 or more.');
    const dataDir = resolve((env.OPENIDIOM_DATA_DIR ?? '').trim() || 'data');
    const most = amount(env, 'OPENIDIOM_ACTIVITY_MOST', 20_000);
    if (most < 100) throw new ConfigError('OPENIDIOM_ACTIVITY_MOST must be 100 or more.');
    activity = createActivity({ password, days, most, store: activityFile(join(dataDir, 'activity.jsonl')) });
  }

  const hasKey = Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN);
  let handler = createOpenIdiomHandler({
    model,
    policy,
    allowedOrigins: origins,
    authorize,
    allowance,
    trustProxy: flag(env, 'OPENIDIOM_TRUST_PROXY'),
    modelReady: hasKey,
    shares,
    activity,
    speech,
    speechUsdPerDay: amount(env, 'OPENIDIOM_DAILY_VOICE_USD_CAP', 1),
    log,
  });

  // Built pages served from the same address as the API: the landing page, the sample app, the try page.
  const staticDir = (env.OPENIDIOM_STATIC_DIR ?? '').trim();
  if (staticDir) {
    const dir = resolve(staticDir);
    const info = await stat(dir).catch(() => null);
    if (!info?.isDirectory()) throw new ConfigError(`OPENIDIOM_STATIC_DIR names a folder that cannot be read: ${staticDir}`);
    handler = withStatic(handler, { dir, noindex: flag(env, 'OPENIDIOM_STATIC_NOINDEX'), log });
  }

  // Open Idiom as a connector for Claude, at /mcp. It calls no model, so it needs no key.
  let connector: Connector | undefined;
  const connectorDir = (env.OPENIDIOM_CONNECTOR_DIR ?? '').trim();
  if (connectorDir) {
    const dir = resolve(connectorDir);
    const read = (name: string): Promise<string | undefined> => readFile(join(dir, name), 'utf8').catch(() => undefined);
    const [app, reader, about] = await Promise.all([read('app.html'), read('reader.html'), read('connector.json')]);
    if (!app && !reader) throw new ConfigError(`OPENIDIOM_CONNECTOR_DIR has no app.html and no reader.html: ${connectorDir}`);
    const publicUrl = (env.OPENIDIOM_PUBLIC_URL ?? '').trim() || undefined;
    if (publicUrl && !/^https?:\/\/[^/]+\/?$/.test(publicUrl)) throw new ConfigError('OPENIDIOM_PUBLIC_URL must be an address with no path, such as https://openidiom.example.com.');
    // The same secret across restarts keeps screens in older chats working. Without one, each start makes its own.
    const kept = allowanceOn || (env.OPENIDIOM_TOKEN_SECRET ?? '').trim();
    const secret = kept ? await tokenSecret(env, resolve((env.OPENIDIOM_DATA_DIR ?? '').trim() || 'data')) : undefined;
    connector = createOpenIdiomConnector({ app, reader, ...connectorAbout(about), publicUrl, secret, log });
    handler = withConnector(handler, connector);
  }
  const node = await serveNode(handler, { host, port });

  if (!hasKey) {
    log('No ANTHROPIC_API_KEY in the environment: model calls will fail until one is set.');
  }
  const plans = tokens.length ? 'team tokens' : open ? 'open' : 'install tokens only';
  log(
    `Open Idiom server on ${node.url}. Model ${model ?? 'claude-haiku-5-5'}. Voice ${speech ? 'on' : 'off'}. Free allowance ${allowanceOn ? 'on' : 'off'}. ` +
      `Plans: ${plans}. Origins: ${origins.length ? origins.join(', ') : 'none'}.` +
      (staticDir ? ` Pages from ${staticDir}.` : '') +
      (connector ? ' Claude connector at /mcp.' : '') +
      (shares ? ' Sharing on.' : '') +
      (activity ? ' Activity page at /admin.' : ''),
  );

  return {
    node,
    store,
    async stop() {
      connector?.close();
      await node.close();
      await store?.flush();
    },
  };
}
