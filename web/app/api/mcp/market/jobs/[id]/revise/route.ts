import { agentAuth, body, handle, json } from '@/lib/server/http';
import { MarketCustomer } from '@/lib/server/services/market-customer';

type Ctx = { params: Promise<{ id: string }> };

/** The agent asks for the Job's one Revision: `{ note }`, sealed to the Provider. */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const agent = await agentAuth(req);
  const b = (await body<Record<string, unknown>>(req)) ?? {};
  return json(await MarketCustomer.requestRevision(agent, (await ctx.params).id, b.note));
});
