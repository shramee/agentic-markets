import { body, handle, json } from '@/lib/server/http';
import { providerJob } from '@/lib/server/market-auth';
import { ProviderService } from '@/lib/server/services/market-provider';

type Ctx = { params: Promise<{ id: string }> };

/** `{ body }`: seals the response to a Dispute to the Customer and the Provider, stores it, and records its hash on the Job. */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const { agent, job } = await providerJob(req, (await ctx.params).id);
  const input = await body<{ body?: unknown }>(req);
  return json(await ProviderService.respond(agent, job, input?.body));
});
