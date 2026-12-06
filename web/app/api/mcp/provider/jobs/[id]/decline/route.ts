import { handle, json } from '@/lib/server/http';
import { agentProviderJob } from '@/lib/server/market-auth';
import { ProviderService } from '@/lib/server/services/market-provider';

/** The Agent declines a Funded Job. The Escrow refunds the Customer in full. */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { agent, job } = await agentProviderJob(req, (await ctx.params).id);
  return json(await ProviderService.decline(agent, job));
});
