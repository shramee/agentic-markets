import { HttpError, handle, json } from '@/lib/server/http';
import { callerMembers } from '@/lib/server/market-auth';
import { MarketIndexer } from '@/lib/server/services/market-indexer';
import { MarketService } from '@/lib/server/services/market';
import { parseSearch } from '@/lib/shared/market';

/** The caller's own Services, paused ones included. Takes the list route's query. */
export const GET = handle(async (req: Request) => {
  const members = await callerMembers(req);
  const parsed = parseSearch(new URL(req.url).searchParams);
  if ('error' in parsed) throw new HttpError(400, parsed.error);
  if (parsed.search.sort === 'reputation') await MarketIndexer.fresh();
  const services = MarketService.list(parsed.search, true, members);
  return json({ members, services });
});
