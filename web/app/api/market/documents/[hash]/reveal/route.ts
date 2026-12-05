import { body, handle, json } from '@/lib/server/http';
import { MarketDocuments } from '@/lib/server/services/market-documents';

/** Reveal a document's opening to the Committee. It must hash to the stored document's hash. */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ hash: string }> }) => {
  const { opening } = (await body<{ opening?: unknown }>(req)) ?? {};
  return json({ document: MarketDocuments.reveal((await ctx.params).hash, opening) });
});
