import { isAddressEqual } from 'viem';
import { env } from '@/lib/server/env';
import { HttpError, body, handle, json } from '@/lib/server/http';
import { approveJoin, type JoinRequestJson } from '@/lib/server/mist';

/** The reserve's half of a join. The admission policy (KYC, invite) goes here. */
export const POST = handle(async (req: Request) => {
  const r = await body<JoinRequestJson>(req);
  if (!r.reserve || !isAddressEqual(r.reserve, env().book.reserve)) throw new HttpError(403, 'Not admitted to this reserve.');
  return json(await approveJoin(r));
});
