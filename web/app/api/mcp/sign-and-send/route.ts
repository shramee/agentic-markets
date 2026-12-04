import { HttpError, agentAuth, body, handle, json } from '@/lib/server/http';
import { PaymentService } from '@/lib/server/services/payments';

interface SendBody {
  /** `transfer` (send_usdc) or `x402` (settling a 402 challenge). */
  type?: 'transfer' | 'x402';
  to: string;
  /** USDC, as a decimal string ("0.25"). */
  amountUsdc: string;
}

/** Policy check, then a USDC transfer signed by the agent's key. */
export const POST = handle(async (req: Request) => {
  const agent = await agentAuth(req);
  const b = await body<SendBody>(req);
  const type = b.type ?? 'transfer';
  if (type !== 'transfer' && type !== 'x402') throw new HttpError(400, 'type is transfer or x402.');
  const { txHash } = await PaymentService.transfer(agent, b.to, b.amountUsdc, type);
  return json({ txHash });
});
