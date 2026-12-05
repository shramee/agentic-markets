// Submits MIST spends from the relayer through the RelayRouter, which pays the
// relayer out of the spend; the user's address never signs them.
import { isAddressEqual, type Hex } from 'viem';
import { env } from '@/lib/server/env';
import { HttpError, body, handle, json } from '@/lib/server/http';
import { relaySpend } from '@/lib/server/relay';
import { isSpend } from '@/lib/shared/relay';

export const POST = handle(async (req: Request) => {
  const tx = await body<{ to: Hex; data: Hex }>(req);
  if (!tx.data || !isSpend(tx.data) || !isAddressEqual(tx.to, env().book.chamber)) {
    throw new HttpError(400, 'The relayer only submits Chamber spends.');
  }
  return json(await relaySpend(tx.data));
});
