import { marketEnv } from '@/lib/server/env';
import { HttpError, handle, json } from '@/lib/server/http';
import { MarketIndexer } from '@/lib/server/services/market-indexer';
import { memberNamehash } from '@/lib/shared/market-jobs';

type Ctx = { params: Promise<{ name: string }> };

/**
 * A Provider's public record: Reputation (Jobs completed, average score,
 * Disputes lost) and Reviews, newest first. `:name` is a Member name, a label
 * under the Member parent name, or the namehash. Query: `limit`, `offset` for Reviews.
 */
export const GET = handle(async (req: Request, ctx: Ctx) => {
  const member = memberNamehash(decodeURIComponent((await ctx.params).name), marketEnv().memberParent);
  if ('error' in member) throw new HttpError(400, member.error);
  const q = new URL(req.url).searchParams;
  const limit = Math.min(Math.max(Number(q.get('limit') ?? 50) || 50, 1), 200);
  const offset = Math.max(Number(q.get('offset') ?? 0) || 0, 0);
  await MarketIndexer.fresh();
  return json({
    name: member.name,
    namehash: member.hash,
    account: MarketIndexer.account(member.hash),
    reputation: MarketIndexer.reputation(member.hash),
    reviews: MarketIndexer.reviews(member.hash, limit, offset),
  });
});
