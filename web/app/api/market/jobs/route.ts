import { marketEnv } from '@/lib/server/env';
import { HttpError, handle, json, privateRead, publicRead } from '@/lib/server/http';
import { MarketIndexer } from '@/lib/server/services/market-indexer';
import { parseJobSearch } from '@/lib/shared/market-jobs';

/**
 * Jobs read from the Escrow, newest first. Query: `provider` (Member name, label or namehash),
 * `customer` (a one-time Customer key), `status` (comma-separated), `limit`, `offset`.
 * A read by `customer` is never cached by a shared cache, which would group the one-time keys.
 */
export const GET = handle(async (req: Request) => {
  const parsed = parseJobSearch(new URL(req.url).searchParams, marketEnv().memberParent);
  if ('error' in parsed) throw new HttpError(400, parsed.error);
  await MarketIndexer.fresh();
  return json({ jobs: MarketIndexer.jobs(parsed.search) }, { headers: parsed.search.customer ? privateRead : publicRead(5, 10) });
});
