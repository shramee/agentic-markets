import { HttpError, body, handle, json } from '@/lib/server/http';
import { callerMembers } from '@/lib/server/market-auth';
import { MarketIndexer } from '@/lib/server/services/market-indexer';
import { MarketService } from '@/lib/server/services/market';
import { parseSearch } from '@/lib/shared/market';

/**
 * Live Services. Query: `q`, `tag`, `provider`, `sort` (newest, price_asc, price_desc, reputation), `limit`, `offset`.
 * `reputations` holds each Provider's Reputation by Member name, or null while the index catches up for the
 * first time. Sorting by Reputation fails with 503 until then.
 */
export const GET = handle(async (req: Request) => {
  const parsed = parseSearch(new URL(req.url).searchParams);
  if ('error' in parsed) throw new HttpError(400, parsed.error);
  if (parsed.search.sort === 'reputation') await MarketIndexer.fresh();
  const services = MarketService.list(parsed.search);
  return json({ services, reputations: await MarketService.reputations(services) });
});

/** A new Service under a Member name the caller holds. */
export const POST = handle(async (req: Request) => {
  const members = await callerMembers(req);
  const input = await body<Record<string, unknown>>(req);
  return json({ service: MarketService.create(members, input ?? {}) }, { status: 201 });
});
