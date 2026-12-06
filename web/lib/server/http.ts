import 'server-only';
import type { AgentRow } from './db';
import { sha256 } from './secrets';
import { AgentService } from './services/agent';
import { KeyService } from './services/keys';
import { PolicyError } from './services/payments';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const replacer = (_: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);

export function json(body: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(body, replacer), {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
}

/**
 * `Cache-Control` for a read that is the same for everyone: a shared cache
 * serves it for `maxAge` seconds, then for `stale` more while it refreshes.
 */
export const publicRead = (maxAge: number, stale: number) => ({ 'cache-control': `public, s-maxage=${maxAge}, stale-while-revalidate=${stale}` });

/** `Cache-Control` for a read no shared cache may keep, such as one that names a one-time Customer key. */
export const privateRead = { 'cache-control': 'private, no-store' };

/** Errors are never cached. */
const fail = (body: unknown, status: number) => json(body, { status, headers: { 'cache-control': 'no-store' } });

/** Wraps a handler: HttpError and PolicyError become JSON errors, anything else a 500. */
export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A) => {
    try {
      return await fn(...args);
    } catch (e) {
      if (e instanceof HttpError) return fail({ error: e.message }, e.status);
      if (e instanceof PolicyError) return fail({ error: e.message, remainingDailyLimit: e.remaining }, 403);
      const status = (e as { status?: unknown }).status;
      if (typeof status === 'number' && status >= 400 && status < 500) return fail({ error: (e as Error).message }, status);
      console.error(e);
      return fail({ error: (e as Error).message ?? 'Internal error' }, 500);
    }
  };
}

export async function body<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, 'Expected a JSON body.');
  }
}

export const DEVICE_HEADER = 'x-agent-device';
export const PATH_HEADER = 'x-agent-path';

/**
 * The agent an MCP host runs as. `Authorization: Bearer <apiKey>` names the
 * owner; `x-agent-device` and `x-agent-path` (URI-encoded) pick the owner's
 * agent for that host, which is created on first contact.
 */
export async function agentAuth(req: Request): Promise<AgentRow> {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '');
  const owner = m && KeyService.owner(m[1]);
  if (!owner) throw new HttpError(401, 'Missing or invalid API key.');
  const read = (h: string) => {
    try {
      return decodeURIComponent(req.headers.get(h) ?? '').trim();
    } catch {
      return '';
    }
  };
  const device = read(DEVICE_HEADER);
  const path = read(PATH_HEADER);
  if (!device || !path || device.length > 120 || path.length > 500) {
    throw new HttpError(400, `Send the MCP host's ${DEVICE_HEADER} and ${PATH_HEADER} headers.`);
  }
  return AgentService.forHost(owner, device, path);
}

/**
 * The console's owner id: a hash of `x-console-key`, a key the browser
 * derives from the user's MIST secret. The server never sees the wallet.
 */
export function consoleOwner(req: Request): string {
  const key = req.headers.get('x-console-key');
  if (!key || key.length < 32) throw new HttpError(401, 'Missing console key: connect your wallet.');
  return sha256(key);
}

export function ownedAgent(req: Request, id: string): AgentRow {
  const agent = AgentService.get(id);
  if (!agent || agent.owner_hash !== consoleOwner(req)) throw new HttpError(404, 'No such agent wallet.');
  return agent;
}
