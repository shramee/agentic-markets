import { handle, json } from '@/lib/server/http';
import { providerJob } from '@/lib/server/market-auth';
import { ProviderService } from '@/lib/server/services/market-provider';

type Ctx = { params: Promise<{ id: string }> };

/** The Provider declines the Job; the Customer is refunded in full. */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const { agent, job } = await providerJob(req, (await ctx.params).id);
  return json(await ProviderService.decline(agent, job));
});
