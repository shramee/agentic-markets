import { HttpError, body, handle, json, publicRead } from '@/lib/server/http';
import { callerMembers } from '@/lib/server/market-auth';
import { MarketIndexer } from '@/lib/server/services/market-indexer';
import { MarketService } from '@/lib/server/services/market';
import { MemberService } from '@/lib/server/services/members';
import { parseSearch } from '@/lib/shared/market';

/**
 * Live Services of bound Members. Query: `q`, `tag`, `provider`, `sort` (newest, price_asc, price_desc, reputation), `limit`, `offset`.
 * `reputations` holds each Provider's Reputation by Member name, or null while the index catches up for the
 * first time. Sorting by Reputation fails with 503 until then.
 */
export const GET = handle(async (req: Request) => {
  const parsed = parseSearch(new URL(req.url).searchParams);
  if ('error' in parsed) throw new HttpError(400, parsed.error);
  if (parsed.search.sort === 'reputation') await MarketIndexer.fresh();
  const bound = await MemberService.bound(MarketService.providers());
  const services = MarketService.list(parsed.search, false, [...bound]);
  return json({ services, reputations: await MarketService.reputations(services) }, { headers: publicRead(10, 15) });
});

/**
 * A new Service under a Member name the caller holds. The name is bound on
 * Hedera when it is not (or rebound when its ENS address changed); a name that
 * cannot be bound keeps its Service hidden, with `bindError` saying why.
 */
export const POST = handle(async (req: Request) => {
  const members = await callerMembers(req);
  const input = await body<Record<string, unknown>>(req);
  const service = MarketService.create(members, input ?? {});
  try {
    const binding = await MemberService.bind(service.provider);
    return json({ service, bound: true, bindTx: binding.txHash }, { status: 201 });
  } catch (e) {
    return json({ service, bound: false, bindError: (e as Error).message }, { status: 201 });
  }
});
