import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { consoleOwnerId, memberClaimMessage, type MemberClaim } from './member-claim';

const claim: MemberClaim = { label: 'Alice', chainId: 296, owner: '12345', inbox: '0xABCD', consoleOwner: 'c0ffee' };

describe('memberClaimMessage', () => {
  it('commits to the label, chain, owner, inbox and console owner', () => {
    expect(memberClaimMessage(claim)).toBe('MIST Member name claim v1\nName: alice\nChain: 296\nOwner: 12345\nInbox: 0xabcd\nConsole: c0ffee');
  });

  it('differs when any field differs', () => {
    const base = memberClaimMessage(claim);
    for (const change of [{ label: 'bob' }, { chainId: 1 }, { owner: '1' }, { inbox: '0xabce' as const }, { consoleOwner: 'beef' }]) {
      expect(memberClaimMessage({ ...claim, ...change })).not.toBe(base);
    }
  });
});

describe('consoleOwnerId', () => {
  it("is the server's SHA-256 hex of the console key", () => {
    const key = 'a1'.repeat(32);
    expect(consoleOwnerId(key)).toBe(createHash('sha256').update(key).digest('hex'));
  });
});
