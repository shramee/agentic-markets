// Submits calls that carry their own authorization (spends, reserve-signed
// joins) from the relayer, so the user's address never signs them.
import { isAddressEqual, type Hex } from 'viem';
import { mistChain, sendFrom } from '@/lib/server/chain';
import { env } from '@/lib/server/env';
import { HttpError, body, handle, json } from '@/lib/server/http';
import { relayedCall } from '@/lib/shared/relay';

export const POST = handle(async (req: Request) => {
  const tx = await body<{ to: Hex; data: Hex }>(req);
  const call = tx.data && relayedCall(tx.data);
  const { book } = env();
  const allowed =
    (call === 'handleZkp' && isAddressEqual(tx.to, book.chamber)) || (call === 'registerUser' && isAddressEqual(tx.to, book.registrar));
  if (!allowed) throw new HttpError(400, 'The relayer only submits Chamber spends and registrar joins.');
  // Simulate first: a failing proof costs the relayer nothing.
  await mistChain().publicClient.call({ account: mistChain().relayer, to: tx.to, data: tx.data }).catch((e) => {
    throw new HttpError(400, `The call would revert: ${(e as Error).message.split('\n')[0]}`);
  });
  const sent = await sendFrom(mistChain().relayer, { to: tx.to, data: tx.data });
  return json(sent);
});
