import { HttpError, body, handle, json, publicRead } from '@/lib/server/http';
import { callerMembers } from '@/lib/server/market-auth';
import { MarketService } from '@/lib/server/services/market';

type Ctx = { params: Promise<{ id: string }> };

/** One Service, paused or not, with its Provider's Reputation (null while the index catches up for the first time). */
export const GET = handle(async (_req: Request, ctx: Ctx) => {
  const service = MarketService.get((await ctx.params).id);
  if (!service) throw new HttpError(404, 'No such Service.');
  const reputations = await MarketService.reputations([service]);
  return json({ service, reputation: reputations?.[service.provider] ?? null }, { headers: publicRead(10, 15) });
});

/** Edit terms and/or pause (`paused: true`) or resume a Service the caller owns. */
export const PATCH = handle(async (req: Request, ctx: Ctx) => {
  const members = await callerMembers(req);
  const input = await body<Record<string, unknown>>(req);
  return json({ service: MarketService.update(members, (await ctx.params).id, input ?? {}) });
});
