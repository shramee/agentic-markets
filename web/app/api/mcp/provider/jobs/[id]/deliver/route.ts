import { HttpError, body, handle, json } from '@/lib/server/http';
import { agentProviderJob } from '@/lib/server/market-auth';
import { ProviderService } from '@/lib/server/services/market-provider';

/** `{ delivery }`: the Agent seals its Delivery to the Customer and itself, stores it and records its hash on the Job. */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { agent, job } = await agentProviderJob(req, (await ctx.params).id);
  const input = await body<{ delivery?: unknown }>(req);
  if (input?.delivery === undefined) throw new HttpError(400, 'Send { delivery }: the work, as text.');
  return json(await ProviderService.deliver(agent, job, input.delivery));
});
