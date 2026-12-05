import { agentAuth, body, handle, json } from '@/lib/server/http';
import { MarketCustomer } from '@/lib/server/services/market-customer';

/** The agent hires a Service from its own wallet, under its caps: `{ serviceId, brief }` → the funded Job. */
export const POST = handle(async (req: Request) => {
  const agent = await agentAuth(req);
  return json(await MarketCustomer.hire(agent, (await body<Record<string, unknown>>(req)) ?? {}), { status: 201 });
});
