import { isAddress, type Hex } from 'viem';
import { HttpError, body, handle, json } from '@/lib/server/http';
import { quoteRelay } from '@/lib/server/relay';

/**
 * The fee for one relayed spend, fixed before proving. `recipient` gets `gas`
 * (native, display units) and the withdrawal's rest; null quotes a fee-only spend.
 */
export const POST = handle(async (req: Request) => {
  const { recipient = null, gas } = await body<{ recipient?: Hex | null; gas?: string }>(req);
  if (recipient !== null && !isAddress(recipient)) throw new HttpError(400, 'Not an address.');
  if (gas !== undefined && !/^\d+(\.\d+)?$/.test(gas)) throw new HttpError(400, 'Gas looks like 2 or 0.5.');
  return json(await quoteRelay({ recipient, gas }));
});
