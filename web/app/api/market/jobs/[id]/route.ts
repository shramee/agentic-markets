import { marketEnv } from '@/lib/server/env';
import { HttpError, handle, json } from '@/lib/server/http';
import { MarketIndexer } from '@/lib/server/services/market-indexer';

type Ctx = { params: Promise<{ id: string }> };

/** One Job, with its Review and Ruling reason once they exist. */
export const GET = handle(async (_req: Request, ctx: Ctx) => {
  marketEnv();
  await MarketIndexer.fresh();
  const job = MarketIndexer.job((await ctx.params).id);
  if (!job) throw new HttpError(404, 'No such Job.');
  return json({ job });
});
