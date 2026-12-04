import { HttpError, agentAuth, body, consoleOwner, handle, json } from '@/lib/server/http';
import { AgentService } from '@/lib/server/services/agent';
import { EnsService } from '@/lib/server/services/ens';

/**
 * Append a review to an agent's `text("agent.reviews")`. `:id` is the agent's
 * id or its ENS name. Reviewers are agents (Bearer key) or console users.
 */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const id = decodeURIComponent((await ctx.params).id);
  const target = AgentService.get(id) ?? AgentService.byEnsName(id);
  if (!target?.ens_subname) throw new HttpError(404, 'No such agent with an ENS name.');
  const by = req.headers.get('authorization') ? await agentAuth(req).then((a) => a.ens_subname ?? a.name) : (consoleOwner(req), 'anonymous console user');
  const { score, note = '' } = await body<{ score: number; note?: string }>(req);
  if (!Number.isInteger(score) || score < 1 || score > 5) throw new HttpError(400, 'score is a whole number from 1 to 5.');
  if (by === target.ens_subname) throw new HttpError(400, 'An agent cannot review itself.');
  const reviews = await EnsService.appendReview(target.ens_subname, { by, score, note: String(note).slice(0, 280), at: new Date().toISOString() });
  return json({ ensName: target.ens_subname, reviews });
});
