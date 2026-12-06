import { marketEnv } from '@/lib/server/env';
import { HttpError, handle, json, publicRead } from '@/lib/server/http';
import { MarketIndexer } from '@/lib/server/services/market-indexer';
import { intParam, memberNamehash } from '@/lib/shared/market-jobs';

type Ctx = { params: Promise<{ name: string }> };

/**
 * A Provider's public record: the Escrow's Reputation (Jobs completed, average
 * score, Disputes lost), read from chain, and Reviews, newest first. `:name` is
 * a Member name, a label under the Member parent name, or the namehash.
 * Query: `limit`, `offset` for Reviews.
 */
export const GET = handle(async (req: Request, ctx: Ctx) => {
  const member = memberNamehash(decodeURIComponent((await ctx.params).name), marketEnv().memberParent);
  if ('error' in member) throw new HttpError(400, member.error);
  const q = new URL(req.url).searchParams;
  const limit = intParam(q.get('limit'), 'limit', 50, 1, 200);
  if (typeof limit === 'object') throw new HttpError(400, limit.error);
  const offset = intParam(q.get('offset'), 'offset', 0, 0, 1_000_000);
  if (typeof offset === 'object') throw new HttpError(400, offset.error);
  await MarketIndexer.fresh();
  const [reputation, account] = await Promise.all([MarketIndexer.reputationOf(member.hash), MarketIndexer.account(member.hash)]);
  return json({ name: member.name, namehash: member.hash, account, reputation, reviews: MarketIndexer.reviews(member.hash, limit, offset) }, { headers: publicRead(10, 15) });
});
