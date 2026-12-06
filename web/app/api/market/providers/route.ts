import { marketEnv } from '@/lib/server/env';
import { HttpError, handle, json, publicRead } from '@/lib/server/http';
import { MarketIndexer } from '@/lib/server/services/market-indexer';
import { intParam } from '@/lib/shared/market-jobs';

/**
 * Providers with closed Jobs, best Reputation first: the Escrow's counters as
 * of the last scan. Query: `limit`, `offset`.
 */
export const GET = handle(async (req: Request) => {
  marketEnv();
  const q = new URL(req.url).searchParams;
  const limit = intParam(q.get('limit'), 'limit', 50, 1, 200);
  if (typeof limit === 'object') throw new HttpError(400, limit.error);
  const offset = intParam(q.get('offset'), 'offset', 0, 0, 1_000_000);
  if (typeof offset === 'object') throw new HttpError(400, offset.error);
  await MarketIndexer.fresh();
  return json({ providers: MarketIndexer.providers(limit, offset) }, { headers: publicRead(10, 15) });
});
