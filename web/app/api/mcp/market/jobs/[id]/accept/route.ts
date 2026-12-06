import { agentAuth, handle, json } from '@/lib/server/http';
import { MarketCustomer } from '@/lib/server/services/market-customer';

type Ctx = { params: Promise<{ id: string }> };

/** The agent accepts a Delivered Job's Delivery, which releases its funds to the Provider. */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const agent = await agentAuth(req);
  return json(await MarketCustomer.acceptDelivery(agent, (await ctx.params).id));
});
