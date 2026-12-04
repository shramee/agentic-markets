import { HttpError, consoleOwner, handle, json } from '@/lib/server/http';
import { KeyService } from '@/lib/server/services/keys';

/** Revoke a key: MCP hosts using it stop working at once. */
export const DELETE = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  if (!KeyService.revoke(consoleOwner(req), (await ctx.params).id)) throw new HttpError(404, 'No such key.');
  return json({ revoked: true });
});
