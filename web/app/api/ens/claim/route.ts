import { isAddress, type Hex } from 'viem';
import { HttpError, body, consoleOwner, handle, json } from '@/lib/server/http';
import { MemberService } from '@/lib/server/services/members';
import { validLabel } from '@/lib/shared/names';

/** The caller's Member name and its Member key address, or `{ name: null }`. */
export const GET = handle(async (req: Request) => {
  const row = MemberService.forOwner(consoleOwner(req));
  return json(row ? { name: row.name, member: row.member_address } : { name: null });
});

/**
 * A human's Member name: `<label>.<parent>`, owned by and resolving to their
 * Member key, with a `mist.receive` record that pays their treasury. The
 * browser derives the Member key from the MIST secret, so the name never
 * points at the main wallet, and signs the claim with it: the server writes
 * ENS only when the Member key signed this label, treasury and console owner.
 */
export const POST = handle(async (req: Request) => {
  const ownerHash = consoleOwner(req);
  const { label, member, owner, inbox, signature } = await body<{ label: string; member: Hex; owner: string; inbox: Hex; signature: Hex }>(req);
  const name = String(label ?? '').toLowerCase();
  if (!validLabel(name)) throw new HttpError(400, 'Names are 3–32 characters: a-z, 0-9 and inner hyphens.');
  if (!isAddress(member ?? '', { strict: false })) throw new HttpError(400, 'member is the Member key address.');
  if (!/^\d{1,80}$/.test(owner ?? '') || !/^0x[0-9a-f]{2432}$/i.test(inbox ?? '')) {
    throw new HttpError(400, 'owner is a decimal field element and inbox a 1216-byte X-Wing public key.');
  }
  if (!/^0x[0-9a-f]{130}$/i.test(signature ?? '')) throw new HttpError(400, 'signature is the Member key signature over the claim message.');
  try {
    const row = await MemberService.claim({ ownerHash, label: name, member, owner, inbox, signature });
    return json({ name: row.name, member: row.member_address }, { status: 201 });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
