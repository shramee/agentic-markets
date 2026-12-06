import { describe, expect, it } from 'vitest';
import { consoleKey, memberAddress, memberKey } from './identity';

const secret = '123456789012345678901234567890123456789012345678901234567890';

describe('memberKey', () => {
  it('is the same key for the same secret and a different one for another', () => {
    expect(memberKey(secret)).toBe(memberKey(secret));
    expect(memberKey(secret)).not.toBe(memberKey('42'));
  });

  it('is a 32-byte key in its own domain, apart from the console key', () => {
    expect(memberKey(secret)).toMatch(/^0x[0-9a-f]{64}$/);
    expect(memberKey(secret).slice(2)).not.toBe(consoleKey(secret));
  });

  it('has an address of its own', () => {
    expect(memberAddress(secret)).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(memberAddress(secret)).toBe(memberAddress(secret));
  });
});
