/** What every path of the server answers with. */

export function json(status: number, body: unknown, headers?: HeadersInit): Response {
  const out = new Headers(headers);
  out.set('content-type', 'application/json; charset=utf-8');
  out.set('cache-control', 'no-store');
  return new Response(JSON.stringify(body), { status, headers: out });
}

export const failure = (status: number, error: string, message: string, headers?: HeadersInit): Response => json(status, { error, message }, headers);

export function bearer(req: Request): string | null {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.get('authorization') ?? '');
  return match ? match[1] : null;
}

export function isJson(req: Request): boolean {
  return /^application\/(?:[\w.+-]+\+)?json\b/i.test(req.headers.get('content-type') ?? '');
}
