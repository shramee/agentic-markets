import { HttpError, body, handle, json } from '@/lib/server/http';
import { callerMembers } from '@/lib/server/market-auth';
import { MarketService } from '@/lib/server/services/market';
import { MemberService } from '@/lib/server/services/members';
import { parseSearch } from '@/lib/shared/market';

/** Live Services of bound Members. Query: `q`, `tag`, `provider`, `sort` (newest, price_asc, price_desc), `limit`, `offset`. */
export const GET = handle(async (req: Request) => {
  const parsed = parseSearch(new URL(req.url).searchParams);
  if ('error' in parsed) throw new HttpError(400, parsed.error);
  const bound = await MemberService.bound(MarketService.providers());
  return json({ services: MarketService.list(parsed.search, false, [...bound]) });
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
