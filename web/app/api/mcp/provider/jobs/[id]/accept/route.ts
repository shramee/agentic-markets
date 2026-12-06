import { agentAuth, handle, json } from '@/lib/server/http';
import { ProviderJobs } from '@/lib/server/services/market-provider';

/** The Agent accepts a Funded Job, signed with its key. Refused when the Job's terms match none of its Services. */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  return json(await ProviderJobs.accept(await agentAuth(req), (await ctx.params).id));
});
