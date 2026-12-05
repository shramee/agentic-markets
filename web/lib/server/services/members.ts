// MemberService: a human's Member name. It is a name under the parent that
// belongs to the console owner who claimed it, held by and resolving to their
// Member key, with a `mist.receive` record that pays their Treasury. One name
// per owner; the browser derives the Member key, so the server never sees a
// secret.
import 'server-only';
import { getAddress, type Hex } from 'viem';
import { MIST_RECEIVE_KEY, encodeReceive } from '@/lib/shared/receive';
import { db, now, type MemberNameRow } from '../db';
import { env } from '../env';
import { EnsService } from './ens';

export interface ClaimInput {
  ownerHash: string;
  label: string;
  /** The Member key's address, derived in the browser from the MIST secret. */
  member: Hex;
  /** The Treasury's MIST note owner, a decimal field element. */
  owner: string;
  /** The Treasury's X-Wing inbox public key. */
  inbox: Hex;
}

export const MemberService = {
  forOwner(ownerHash: string): MemberNameRow | undefined {
    return db().prepare('SELECT * FROM member_names WHERE owner_hash = ?').get(ownerHash) as MemberNameRow | undefined;
  },

  /**
   * Register `<label>.<parent>` to the Member key and record it for the owner.
   * A claim whose records did not land resumes when repeated with the same
   * label and key.
   */
  async claim(input: ClaimInput): Promise<MemberNameRow> {
    const have = MemberService.forOwner(input.ownerHash);
    if (have) throw new Error(`You already have ${have.name}.`);
    const e = env();
    const member = getAddress(input.member);
    const name = await EnsService.register(input.label.toLowerCase(), member, {
      [MIST_RECEIVE_KEY]: encodeReceive({ chainId: e.chainId, reserve: e.book.reserve, owner: input.owner, inbox: input.inbox }),
    });
    const row: MemberNameRow = { name, owner_hash: input.ownerHash, member_address: member, created_at: now() };
    db().prepare('INSERT INTO member_names (name, owner_hash, member_address, created_at) VALUES (?, ?, ?, ?)').run(row.name, row.owner_hash, row.member_address, row.created_at);
    return row;
  },
};
