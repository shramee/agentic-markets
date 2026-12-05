import { beforeEach, describe, expect, it, vi } from 'vitest';

// The real database runs on an in-memory SQLite file; EnsService is the seam.
vi.mock('server-only', () => ({}));
vi.mock('../env', () => ({
  env: () => ({
    databasePath: ':memory:',
    keySecret: 'test-secret-test-secret-test-secret',
    chainId: 296,
    book: { reserve: '0x50B5C5B67B53DE0A0F756E7a63dB75a02d88DdbB' },
  }),
}));
const ens = vi.hoisted(() => ({ register: vi.fn() }));
vi.mock('./ens', () => ({ EnsService: ens }));

import { db } from '../db';
import { MemberService } from './members';

const member = '0x945d639e2f7ae1a5da8a9817e07f7c499095f061';
const inbox = `0x${'ab'.repeat(1216)}` as const;
const input = { ownerHash: 'owner-1', label: 'Alice', member: member as `0x${string}`, owner: '12345', inbox };

describe('MemberService.claim', () => {
  beforeEach(() => {
    db().exec('DELETE FROM member_names');
    ens.register.mockReset().mockImplementation(async (label: string) => `${label}.agent.mistcash.eth`);
  });

  it('registers the name to the Member key with a mist.receive for the treasury, and records it for the owner', async () => {
    const row = await MemberService.claim(input);
    expect(row.name).toBe('alice.agent.mistcash.eth');
    expect(row.member_address).toBe('0x945D639e2f7Ae1a5da8a9817E07f7C499095F061');

    const [label, owner, texts] = ens.register.mock.calls[0];
    expect(label).toBe('alice');
    expect(owner).toBe(row.member_address);
    expect(JSON.parse(texts['mist.receive'])).toEqual({ v: 1, chainId: 296, reserve: '0x50B5C5B67B53DE0A0F756E7a63dB75a02d88DdbB', owner: '12345', inbox });
    expect(MemberService.forOwner('owner-1')).toMatchObject({ name: 'alice.agent.mistcash.eth' });
  });

  it('gives an owner one name', async () => {
    await MemberService.claim(input);
    await expect(MemberService.claim({ ...input, label: 'second' })).rejects.toThrow('You already have alice.agent.mistcash.eth.');
    expect(ens.register).toHaveBeenCalledTimes(1);
  });

  it('records nothing when the registration fails, so the claim can be repeated', async () => {
    ens.register.mockRejectedValueOnce(new Error('ENS write reverted'));
    await expect(MemberService.claim(input)).rejects.toThrow('ENS write reverted');
    expect(MemberService.forOwner('owner-1')).toBeUndefined();
    await expect(MemberService.claim(input)).resolves.toMatchObject({ name: 'alice.agent.mistcash.eth' });
  });

  it('keeps each owner apart', async () => {
    await MemberService.claim(input);
    await MemberService.claim({ ...input, ownerHash: 'owner-2', label: 'bob' });
    expect(MemberService.forOwner('owner-2')?.name).toBe('bob.agent.mistcash.eth');
    expect(MemberService.forOwner('owner-3')).toBeUndefined();
  });
});
