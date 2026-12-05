import { HttpError, body, handle, json } from '@/lib/server/http';
import { callerMembers } from '@/lib/server/market-auth';
import { MarketService } from '@/lib/server/services/market';
import { parseSearch } from '@/lib/shared/market';

/** Live Services. Query: `q`, `tag`, `provider`, `sort` (newest, price_asc, price_desc), `limit`, `offset`. */
export const GET = handle(async (req: Request) => {
  const parsed = parseSearch(new URL(req.url).searchParams);
  if ('error' in parsed) throw new HttpError(400, parsed.error);
  return json({ services: MarketService.list(parsed.search) });
});

/** A new Service under a Member name the caller holds. */
export const POST = handle(async (req: Request) => {
  const members = await callerMembers(req);
  const input = await body<Record<string, unknown>>(req);
  return json({ service: MarketService.create(members, input ?? {}) }, { status: 201 });
});
