import { HttpError, handle, json } from '@/lib/server/http';
import { callerMembers } from '@/lib/server/market-auth';
import { MarketService } from '@/lib/server/services/market';
import { MemberService } from '@/lib/server/services/members';
import { parseSearch } from '@/lib/shared/market';

/** The caller's own Services, paused ones included, and which of their Member names are bound. Takes the list route's query. */
export const GET = handle(async (req: Request) => {
  const members = await callerMembers(req);
  const parsed = parseSearch(new URL(req.url).searchParams);
  if ('error' in parsed) throw new HttpError(400, parsed.error);
  const services = members.flatMap((provider) => MarketService.list({ ...parsed.search, provider }, true));
  const bound = await MemberService.bound(members);
  return json({ members, bound: Object.fromEntries(members.map((m) => [m, bound.has(m)])), services });
});
