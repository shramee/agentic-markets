import { handle, json, ownedAgent } from '@/lib/server/http';
import { AgentService } from '@/lib/server/services/agent';

/** Issue a new API key; the old one stops working. */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const agent = ownedAgent(req, (await ctx.params).id);
  return json({ apiKey: AgentService.rotateApiKey(agent.id) });
});
