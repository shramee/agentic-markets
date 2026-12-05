import { marketEnv } from '@/lib/server/env';
import { HttpError, handle, json } from '@/lib/server/http';
import { MarketIndexer } from '@/lib/server/services/market-indexer';
import { parseJobSearch } from '@/lib/shared/market-jobs';

/**
 * Jobs read from the Escrow, newest first. Query: `provider` (Member name, label or namehash),
 * `customer` (a one-time Customer key), `status` (comma-separated), `limit`, `offset`.
 */
export const GET = handle(async (req: Request) => {
  const parsed = parseJobSearch(new URL(req.url).searchParams, marketEnv().memberParent);
  if ('error' in parsed) throw new HttpError(400, parsed.error);
  await MarketIndexer.fresh();
  return json({ jobs: MarketIndexer.jobs(parsed.search) });
});
