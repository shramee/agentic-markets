import { handle, json } from '@/lib/server/http';
import { agentProviderJob } from '@/lib/server/market-auth';
import { ProviderService } from '@/lib/server/services/market-provider';

/** The Agent accepts a Funded Job. Refused, sending nothing, when the Job's terms match none of its Services: an MCP host cannot take them as they are. */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { agent, job } = await agentProviderJob(req, (await ctx.params).id);
  return json(await ProviderService.accept(agent, job, false, false));
});
