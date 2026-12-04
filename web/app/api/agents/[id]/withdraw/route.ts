import { HttpError, body, handle, json, ownedAgent } from '@/lib/server/http';
import { PaymentService } from '@/lib/server/services/payments';

/** The owner moves tokens out of an agent's wallet to any address. Not subject to the agent's caps. */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const agent = ownedAgent(req, (await ctx.params).id);
  const { to, amount } = await body<{ to: string; amount: string }>(req);
  if (!to || !amount) throw new HttpError(400, 'Send { to, amount }.');
  return json(await PaymentService.ownerWithdraw(agent, to, amount));
});
