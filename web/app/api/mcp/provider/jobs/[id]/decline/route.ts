import { agentAuth, handle, json } from '@/lib/server/http';
import { ProviderJobs } from '@/lib/server/services/market-provider';

/** The Agent declines a Funded Job, signed with its key. The Escrow refunds the Customer in full. */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  return json(await ProviderJobs.decline(await agentAuth(req), (await ctx.params).id));
});
