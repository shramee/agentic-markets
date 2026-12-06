import { HttpError, handle, json } from '@/lib/server/http';
import { MarketDocuments } from '@/lib/server/services/market-documents';

/** One sealed document by the hash its Job records. */
export const GET = handle(async (_req: Request, ctx: { params: Promise<{ hash: string }> }) => {
  const document = MarketDocuments.get((await ctx.params).hash);
  if (!document) throw new HttpError(404, 'No such document.');
  return json({ document });
});
