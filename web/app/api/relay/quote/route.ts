import { isAddress, type Hex } from 'viem';
import { HttpError, body, handle, json } from '@/lib/server/http';
import { quoteRelay } from '@/lib/server/relay';

/**
 * The terms for one relayed withdrawal, fixed before proving. `recipient`
 * gets `gas` (native, display units) and the rest of the withdrawal;
 * `privateSend` quotes a fee withdrawal that also pays for a private send.
 */
export const POST = handle(async (req: Request) => {
  const { recipient, gas, privateSend } = await body<{ recipient?: Hex; gas?: string; privateSend?: boolean }>(req);
  if (privateSend) return json(await quoteRelay({ privateSend: true }));
  if (!recipient || !isAddress(recipient)) throw new HttpError(400, 'Name the withdrawal\'s recipient address.');
  if (gas !== undefined && !/^\d+(\.\d+)?$/.test(gas)) throw new HttpError(400, 'Gas looks like 2 or 0.5.');
  return json(await quoteRelay({ recipient, gas }));
});
