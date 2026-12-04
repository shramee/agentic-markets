import { tokenInfo } from '@/lib/server/chain';
import { env } from '@/lib/server/env';
import { HttpError, handle, json } from '@/lib/server/http';
import { KeyService } from '@/lib/server/services/keys';

/** What this server offers an MCP host, checked with the API key alone. */
export const GET = handle(async (req: Request) => {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '');
  if (!m || !KeyService.owner(m[1])) throw new HttpError(401, 'Missing or invalid API key.');
  const e = env();
  return json({ chainId: e.chainId, chainName: e.chainName, token: (await tokenInfo()).symbol, ens: !!e.ens });
});
