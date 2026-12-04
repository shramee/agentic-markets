import 'server-only';
import type { AgentRow } from './db';
import { sha256 } from './secrets';
import { AgentService } from './services/agent';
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

/** Wraps a handler: HttpError and PolicyError become JSON errors, anything else a 500. */
export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A) => {
    try {
      return await fn(...args);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, { status: e.status });
      if (e instanceof PolicyError) return json({ error: e.message, remainingDailyLimit: e.remaining }, { status: 403 });
      const status = (e as { status?: unknown }).status;
      if (typeof status === 'number' && status >= 400 && status < 500) return json({ error: (e as Error).message }, { status });
      console.error(e);
      return json({ error: (e as Error).message ?? 'Internal error' }, { status: 500 });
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

/** The agent behind `Authorization: Bearer <apiKey>`. */
export function agentAuth(req: Request): AgentRow {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '');
  const agent = m && AgentService.byApiKey(m[1]);
  if (!agent) throw new HttpError(401, 'Missing or invalid agent API key.');
  return agent;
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
  if (!agent || agent.owner_hash !== consoleOwner(req)) throw new HttpError(404, 'No such agent.');
  return agent;
}
