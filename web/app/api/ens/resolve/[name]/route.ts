import { HttpError, handle, json } from '@/lib/server/http';
import { EnsService } from '@/lib/server/services/ens';

/** `{ address, mistReceive, reviews }` for any .eth name. */
export const GET = handle(async (_req: Request, ctx: { params: Promise<{ name: string }> }) => {
  const name = decodeURIComponent((await ctx.params).name);
  const r = await EnsService.resolve(name);
  if (!r) throw new HttpError(404, `${name} does not resolve.`);
  return json(r);
});
