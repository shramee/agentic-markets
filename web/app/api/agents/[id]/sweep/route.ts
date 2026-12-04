import { handle, json, ownedAgent } from '@/lib/server/http';
import { AgentService } from '@/lib/server/services/agent';

/** Withdraw the agent's shielded inbox (private .eth payments) to its EOA. */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const agent = ownedAgent(req, (await ctx.params).id);
  return json(await AgentService.sweepInbox(agent));
});
