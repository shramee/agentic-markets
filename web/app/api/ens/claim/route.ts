import { zeroAddress, type Hex } from 'viem';
import { env } from '@/lib/server/env';
import { HttpError, body, handle, json } from '@/lib/server/http';
import { EnsService } from '@/lib/server/services/ens';
import { MIST_RECEIVE_KEY, encodeReceive } from '@/lib/shared/receive';

/**
 * A private receive name for a treasury: `<label>.<parent>` with only a
 * `mist.receive` record. Its address record stays empty, so the name never
 * points at the owner's wallet.
 */
export const POST = handle(async (req: Request) => {
  const { label, owner, inbox } = await body<{ label: string; owner: string; inbox: Hex }>(req);
  if (!/^\d{1,80}$/.test(owner ?? '') || !/^0x[0-9a-f]{2432}$/i.test(inbox ?? '')) {
    throw new HttpError(400, 'owner is a decimal field element and inbox a 1216-byte X-Wing public key.');
  }
  const e = env();
  try {
    const name = await EnsService.register(String(label ?? '').toLowerCase(), zeroAddress, {
      [MIST_RECEIVE_KEY]: encodeReceive({ chainId: e.chainId, reserve: e.book.reserve, owner, inbox }),
    });
    return json({ name }, { status: 201 });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
