import { beforeEach, describe, expect, it, vi } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';

// The real database runs on an in-memory SQLite file; EnsService and the chain are stubbed.
vi.mock('server-only', () => ({}));
vi.mock('../env', () => ({
  env: () => ({
    databasePath: ':memory:',
    keySecret: 'test-secret-test-secret-test-secret',
    chainId: 296,
    book: { reserve: '0x50B5C5B67B53DE0A0F756E7a63dB75a02d88DdbB' },
  }),
}));
const ens = vi.hoisted(() => ({ register: vi.fn(), parent: () => 'agent.mistcash.eth' }));
vi.mock('../chain', () => ({ mistChain: vi.fn(), sendFrom: vi.fn() }));
vi.mock('./ens', () => ({ EnsService: ens }));

import { memberClaimMessage } from '@/lib/shared/member-claim';
import { db } from '../db';
import { MarketError } from './market';
import { MemberService, bindPlan } from './members';

const keyA = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const keyB = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const inbox = `0x${'ab'.repeat(1216)}` as const;
const base = { label: 'alice', owner: '12345', inbox, ownerHash: 'owner-1' };

/** A claim the Member key signed, exactly as the browser builds it. */
async function claim(key = keyA, over: Partial<typeof base> = {}, signed: Partial<typeof base> = {}) {
  const c = { ...base, ...over };
  const s = { ...c, ...signed };
  const message = memberClaimMessage({ label: s.label, chainId: 296, owner: s.owner, inbox: s.inbox, consoleOwner: s.ownerHash });
  return { ownerHash: c.ownerHash, label: c.label, owner: c.owner, inbox: c.inbox, member: key.address, signature: await key.signMessage({ message }) };
}

describe('MemberService.claim', () => {
  beforeEach(() => {
    db().exec('DELETE FROM member_names');
    ens.register.mockReset().mockImplementation(async (label: string) => `${label}.agent.mistcash.eth`);
  });

  it('registers the name to the Member key with a mist.receive for the treasury, and records it for the owner', async () => {
    const row = await MemberService.claim(await claim());
    expect(row.name).toBe('alice.agent.mistcash.eth');
    expect(row.member_address).toBe(keyA.address);

    const [label, owner, texts] = ens.register.mock.calls[0];
    expect(label).toBe('alice');
    expect(owner).toBe(keyA.address);
    expect(JSON.parse(texts['mist.receive'])).toEqual({ v: 1, chainId: 296, reserve: '0x50B5C5B67B53DE0A0F756E7a63dB75a02d88DdbB', owner: '12345', inbox });
    expect(MemberService.forOwner('owner-1')).toMatchObject({ name: 'alice.agent.mistcash.eth' });
  });

  describe('refuses before any ENS write', () => {
    it('a signature from another key: the claimed address is not the signer', async () => {
      const forged = { ...(await claim(keyB)), member: keyA.address };
      await expect(MemberService.claim(forged)).rejects.toThrow('did not sign');
      expect(ens.register).not.toHaveBeenCalled();
    });

    it('a malformed signature', async () => {
      await expect(MemberService.claim({ ...(await claim()), signature: '0x1234' })).rejects.toThrow('did not sign');
      expect(ens.register).not.toHaveBeenCalled();
    });

    it('a signature over a different label', async () => {
      await expect(MemberService.claim(await claim(keyA, {}, { label: 'bob' }))).rejects.toThrow('did not sign');
      expect(ens.register).not.toHaveBeenCalled();
    });

    it('a signature over a different inbox or treasury owner', async () => {
      await expect(MemberService.claim(await claim(keyA, {}, { inbox: `0x${'cd'.repeat(1216)}` }))).rejects.toThrow('did not sign');
      await expect(MemberService.claim(await claim(keyA, {}, { owner: '999' }))).rejects.toThrow('did not sign');
      expect(ens.register).not.toHaveBeenCalled();
    });

    it("a replay by another console owner of the first owner's signed claim", async () => {
      const signed = await claim();
      await MemberService.claim(signed);
      ens.register.mockClear();
      await expect(MemberService.claim({ ...signed, ownerHash: 'owner-2' })).rejects.toThrow('did not sign');
      expect(ens.register).not.toHaveBeenCalled();
    });

    it("a second owner claiming the first owner's name with their own valid signature", async () => {
      await MemberService.claim(await claim());
      ens.register.mockClear();
      await expect(MemberService.claim(await claim(keyA, { ownerHash: 'owner-2' }))).rejects.toThrow('already belongs to another account');
      await expect(MemberService.claim(await claim(keyB, { ownerHash: 'owner-2', label: 'alice' }))).rejects.toThrow('already belongs to another account');
      expect(ens.register).not.toHaveBeenCalled();
    });

    it("a second owner claiming the first owner's Member key under another label", async () => {
      await MemberService.claim(await claim());
      ens.register.mockClear();
      await expect(MemberService.claim(await claim(keyA, { ownerHash: 'owner-2', label: 'other' }))).rejects.toThrow('already belongs to another account');
      expect(ens.register).not.toHaveBeenCalled();
    });
  });

  it('gives an owner one name', async () => {
    await MemberService.claim(await claim());
    await expect(MemberService.claim(await claim(keyB, { label: 'second' }))).rejects.toThrow('You already have alice.agent.mistcash.eth.');
    expect(ens.register).toHaveBeenCalledTimes(1);
  });

  it('records nothing when the registration fails, so the claim can be repeated', async () => {
    ens.register.mockRejectedValueOnce(new Error('ENS write reverted'));
    const signed = await claim();
    await expect(MemberService.claim(signed)).rejects.toThrow('ENS write reverted');
    expect(MemberService.forOwner('owner-1')).toBeUndefined();
    await expect(MemberService.claim(signed)).resolves.toMatchObject({ name: 'alice.agent.mistcash.eth' });
  });

  it('keeps each owner apart', async () => {
    await MemberService.claim(await claim());
    await MemberService.claim(await claim(keyB, { ownerHash: 'owner-2', label: 'bob' }));
    expect(MemberService.forOwner('owner-2')?.name).toBe('bob.agent.mistcash.eth');
    expect(MemberService.forOwner('owner-3')).toBeUndefined();
  });
});

const name = 'alice.agent.mistcash.eth';
const eoa = '0x945D639e2f7Ae1a5da8a9817E07f7C499095F061' as const;
const other = '0x02E3759662E8465788db9b7b6A36CE4F42A508aB' as const;
const resolved = (over = {}) => ({ name, address: eoa as `0x${string}` | null, mistReceive: null, managed: true, owner: eoa as `0x${string}`, ...over });
const status = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(MarketError);
    return (e as MarketError).status;
  }
  throw new Error('Expected a MarketError');
};

describe('bindPlan', () => {
  it('binds an unbound name to the address it resolves to', () => {
    expect(bindPlan(name, resolved(), null, null)).toEqual({ action: 'bind', address: eoa });
    expect(bindPlan(name, resolved(), eoa.toLowerCase() as `0x${string}`, null)).toEqual({ action: 'bind', address: eoa });
  });

  it('keeps a binding that already matches, whatever the address case', () => {
    expect(bindPlan(name, resolved(), null, eoa.toLowerCase() as `0x${string}`).action).toBe('keep');
  });

  it('rebinds when the ENS address changed', () => {
    expect(bindPlan(name, resolved({ address: other }), null, eoa)).toEqual({ action: 'bind', address: other });
  });

  it('refuses an address the name does not resolve to', () => {
    expect(status(() => bindPlan(name, resolved(), other, null))).toBe(409);
  });

  it('refuses a name that is not registered or has no address record', () => {
    expect(status(() => bindPlan(name, null, null, null))).toBe(404);
    expect(status(() => bindPlan(name, resolved({ managed: false }), null, null))).toBe(404);
    expect(status(() => bindPlan(name, resolved({ address: null }), null, null))).toBe(409);
    expect(status(() => bindPlan(name, resolved({ address: null }), eoa, null))).toBe(409);
  });
});
