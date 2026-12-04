import { HttpError, body, handle, json, ownedAgent } from '@/lib/server/http';
import { AgentService } from '@/lib/server/services/agent';

/** Bind an agent to an MCP host's device name and agent path, or unbind it (both empty). */
export const PATCH = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const agent = ownedAgent(req, (await ctx.params).id);
  const b = await body<{ device?: string; path?: string }>(req);
  const device = b.device?.trim() || null;
  const path = b.path?.trim() || null;
  if (!device !== !path) throw new HttpError(400, 'A binding needs both a device name and a path.');
  try {
    AgentService.bind(agent.id, device, path);
  } catch {
    throw new HttpError(409, 'Another of your agents is bound to that device and path.');
  }
  return json(await AgentService.view(AgentService.get(agent.id)!));
});
