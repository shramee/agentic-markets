import { HttpError, body, handle, json } from '@/lib/server/http';
import { callerMembers } from '@/lib/server/market-auth';
import { MarketService } from '@/lib/server/services/market';

type Ctx = { params: Promise<{ id: string }> };

/** One Service, paused or not. */
export const GET = handle(async (_req: Request, ctx: Ctx) => {
  const service = MarketService.get((await ctx.params).id);
  if (!service) throw new HttpError(404, 'No such Service.');
  return json({ service });
});

/** Edit terms and/or pause (`paused: true`) or resume a Service the caller owns. */
export const PATCH = handle(async (req: Request, ctx: Ctx) => {
  const members = await callerMembers(req);
  const input = await body<Record<string, unknown>>(req);
  return json({ service: MarketService.update(members, (await ctx.params).id, input ?? {}) });
});
