import type { Hex } from 'viem';
import { HttpError, body, handle, json } from '@/lib/server/http';
import { callerMembers } from '@/lib/server/market-auth';
import { resolveProvider } from '@/lib/server/services/market';
import { MemberService } from '@/lib/server/services/members';

/**
 * Bind a Member name the caller holds to its ENS address on Hedera, or rebind
 * it after its ENS `addr` changed. `{ name?, address? }`: `address` is refused
 * unless the name resolves to it. Returns `{ name, address, txHash }`; `txHash`
 * is null when the registry already held that address.
 */
export const POST = handle(async (req: Request) => {
  const members = await callerMembers(req);
  const input = (await body<{ name?: unknown; address?: unknown }>(req)) ?? {};
  const name = resolveProvider(members, input.name);
  if (input.address !== undefined && !/^0x[0-9a-fA-F]{40}$/.test(String(input.address))) throw new HttpError(400, 'address is a 0x EVM address.');
  return json(await MemberService.bind(name, input.address as Hex | undefined));
});
