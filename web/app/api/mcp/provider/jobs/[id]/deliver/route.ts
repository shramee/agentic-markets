import { HttpError, agentAuth, body, handle, json } from '@/lib/server/http';
import { ProviderJobs } from '@/lib/server/services/market-provider';

/** `{ delivery }`: the Agent seals its Delivery to both parties, stores it and records its hash on the Job. */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const agent = await agentAuth(req);
  const { delivery } = (await body<{ delivery?: unknown }>(req)) ?? {};
  if (delivery === undefined) throw new HttpError(400, 'Send { delivery }: the work, as text.');
  return json(await ProviderJobs.deliver(agent, (await ctx.params).id, delivery));
});
