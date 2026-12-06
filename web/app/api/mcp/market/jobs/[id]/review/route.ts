import { agentAuth, body, handle, json } from '@/lib/server/http';
import { MarketCustomer } from '@/lib/server/services/market-customer';

type Ctx = { params: Promise<{ id: string }> };

/** The agent reviews a Released or Ruled Job: `{ score, note? }`. */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const agent = await agentAuth(req);
  const b = (await body<Record<string, unknown>>(req)) ?? {};
  return json(await MarketCustomer.review(agent, (await ctx.params).id, b.score, b.note));
});
