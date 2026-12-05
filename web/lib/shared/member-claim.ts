// What a Member key signs to claim a human Member name. The browser and the
// server build the identical string, so a claim is bound to one label, one
// treasury (note owner and inbox) and one console owner: it cannot be replayed
// for another name, treasury or account, and no one can claim an address they
// do not hold the key for.
import { sha256, stringToBytes, type Hex } from 'viem';

export interface MemberClaim {
  label: string;
  /** The MIST chain id, as in the name's `mist.receive`. */
  chainId: number;
  /** The treasury's MIST note owner, a decimal field element. */
  owner: string;
  /** The treasury's X-Wing inbox public key. */
  inbox: Hex;
  /** The console owner id: `consoleOwnerId` of the console key. */
  consoleOwner: string;
}

/** The server's id for a console key (a SHA-256 of it), computed the same in the browser. */
export const consoleOwnerId = (consoleKey: string) => sha256(stringToBytes(consoleKey)).slice(2);

export function memberClaimMessage(c: MemberClaim): string {
  return [
    'MIST Member name claim v1',
    `Name: ${c.label.toLowerCase()}`,
    `Chain: ${c.chainId}`,
    `Owner: ${c.owner}`,
    `Inbox: ${c.inbox.toLowerCase()}`,
    `Console: ${c.consoleOwner}`,
  ].join('\n');
}
