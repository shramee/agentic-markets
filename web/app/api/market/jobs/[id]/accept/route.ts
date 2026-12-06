import { body, handle, json } from '@/lib/server/http';
import { providerJob } from '@/lib/server/market-auth';
import { ProviderService } from '@/lib/server/services/market-provider';

type Ctx = { params: Promise<{ id: string }> };

/** The Provider accepts the Job. Refused when its on-chain terms match none of the Provider's Services, unless `acceptTerms` is true. */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const { agent, job } = await providerJob(req, (await ctx.params).id);
  const input = await body<{ acceptTerms?: unknown }>(req).catch(() => ({}) as { acceptTerms?: unknown });
  return json(await ProviderService.accept(agent, job, input?.acceptTerms === true));
});
