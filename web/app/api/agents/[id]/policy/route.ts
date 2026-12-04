import { HttpError, body, handle, json, ownedAgent } from '@/lib/server/http';
import { AgentService } from '@/lib/server/services/agent';
import { parseToken } from '@/lib/server/chain';

export const PATCH = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const agent = ownedAgent(req, (await ctx.params).id);
  const b = await body<{ maxPerTx?: string | number; dailyLimit?: string | number }>(req);
  try {
    const maxPerTx = b.maxPerTx === undefined ? agent.max_per_tx : Number(await parseToken(b.maxPerTx));
    const dailyLimit = b.dailyLimit === undefined ? agent.daily_limit : Number(await parseToken(b.dailyLimit));
    AgentService.updatePolicy(agent.id, maxPerTx, dailyLimit);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  return json(await AgentService.view(AgentService.get(agent.id)!));
});
