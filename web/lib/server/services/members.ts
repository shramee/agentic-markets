// MemberService: a human's Member name. It is a name under the parent that
// belongs to the console owner who claimed it, held by and resolving to their
// Member key, with a `mist.receive` record that pays their Treasury. One name
// per owner. The browser derives the Member key and signs the claim with it, so
// the server never sees a secret and writes ENS only for a key whose holder
// asked.
import 'server-only';
import { getAddress, verifyMessage, type Hex } from 'viem';
import { memberClaimMessage } from '@/lib/shared/member-claim';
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
  /** The Member key's signature over `memberClaimMessage`. */
  signature: Hex;
}

export const MemberService = {
  forOwner(ownerHash: string): MemberNameRow | undefined {
    return db().prepare('SELECT * FROM member_names WHERE owner_hash = ?').get(ownerHash) as MemberNameRow | undefined;
  },

  /**
   * Register `<label>.<parent>` to the Member key and record it for the owner,
   * once the Member key's signature checks out. A name or key another owner
   * holds is refused before ENS is touched. A claim whose records did not land
   * resumes when repeated with the same label and key.
   */
  async claim(input: ClaimInput): Promise<MemberNameRow> {
    const e = env();
    const label = input.label.toLowerCase();
    const member = getAddress(input.member);
    const message = memberClaimMessage({ label, chainId: e.chainId, owner: input.owner, inbox: input.inbox, consoleOwner: input.ownerHash });
    if (!(await verifyMessage({ address: member, message, signature: input.signature }).catch(() => false))) {
      throw new Error('The Member key did not sign this claim.');
    }
    const have = MemberService.forOwner(input.ownerHash);
    if (have) throw new Error(`You already have ${have.name}.`);
    const heldBy = db().prepare('SELECT owner_hash FROM member_names WHERE name = ? OR member_address = ?').get(`${label}.${EnsService.parent()}`, member) as
      | { owner_hash: string }
      | undefined;
    if (heldBy) throw new Error(`${label}.${EnsService.parent()} or its Member key already belongs to another account.`);
    const name = await EnsService.register(label, member, {
      [MIST_RECEIVE_KEY]: encodeReceive({ chainId: e.chainId, reserve: e.book.reserve, owner: input.owner, inbox: input.inbox }),
    });
    const row: MemberNameRow = { name, owner_hash: input.ownerHash, member_address: member, created_at: now() };
    db().prepare('INSERT INTO member_names (name, owner_hash, member_address, created_at) VALUES (?, ?, ?, ?)').run(row.name, row.owner_hash, row.member_address, row.created_at);
    return row;
  },
};
