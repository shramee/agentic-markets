import { handle, json } from '@/lib/server/http';
import { MemberService } from '@/lib/server/services/members';

/** `{ name, address }`: the address a Member name is bound to on Hedera, null while unbound. */
export const GET = handle(async (_req: Request, ctx: { params: Promise<{ name: string }> }) => {
  const name = decodeURIComponent((await ctx.params).name).toLowerCase();
  return json({ name, address: await MemberService.addressOf(name) });
});
