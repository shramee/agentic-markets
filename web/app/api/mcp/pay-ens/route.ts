import { agentAuth, body, handle, json } from '@/lib/server/http';
import { PaymentService } from '@/lib/server/services/payments';

/** Resolve the name's mist.receive, then pay it through MIST. */
export const POST = handle(async (req: Request) => {
  const agent = await agentAuth(req);
  const { ensName, amountUsdc } = await body<{ ensName: string; amountUsdc: string }>(req);
  const r = await PaymentService.payEns(agent, ensName, amountUsdc);
  return json({ txHash: r.txHash, paid: r.name });
});
