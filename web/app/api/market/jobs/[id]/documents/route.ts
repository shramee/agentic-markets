import { handle, json } from '@/lib/server/http';
import { providerJob } from '@/lib/server/market-auth';
import { ProviderService } from '@/lib/server/services/market-provider';

type Ctx = { params: Promise<{ id: string }> };

/** The Job as its Provider sees it: the terms check, open actions and its sealed documents opened with the Agent's inbox. Only the Agent that is the Job's Provider. */
export const GET = handle(async (req: Request, ctx: Ctx) => {
  const { agent, job } = await providerJob(req, (await ctx.params).id);
  return json(await ProviderService.view(agent, job));
});
