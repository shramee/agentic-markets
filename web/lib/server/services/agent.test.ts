import { beforeEach, describe, expect, it, vi } from 'vitest';

// The real database and key encryption run on an in-memory SQLite file. The
// chain-facing modules are stubbed: EnsService is the seam under test here.
vi.mock('server-only', () => ({}));
vi.mock('../env', () => ({
  env: () => ({
    databasePath: ':memory:',
    keySecret: 'test-secret-test-secret-test-secret',
    chainId: 296,
    book: { reserve: '0x50B5C5B67B53DE0A0F756E7a63dB75a02d88DdbB' },
    ens: { parent: 'agent.mistcash.eth' },
  }),
}));
vi.mock('../chain', () => ({ balances: vi.fn(), formatToken: vi.fn(), mistChain: vi.fn() }));
vi.mock('../relay', () => ({ quoteRelay: vi.fn() }));
vi.mock('../mist', async () => {
  const { decrypt } = await import('../secrets');
  return {
    ME: 'me (MIST)',
    agentClient: vi.fn(),
    agentKey: (a: { encrypted_private_key: string }) => decrypt(a.encrypted_private_key),
    agentReceive: async () => ({ owner: '1', inbox: { publicKey: new Uint8Array([1]) } }),
  };
});
const ens = vi.hoisted(() => ({ isTaken: vi.fn(), register: vi.fn(), parent: () => 'agent.mistcash.eth' }));
vi.mock('./ens', () => ({ EnsService: ens }));
const members = vi.hoisted(() => ({ enabled: vi.fn(), bind: vi.fn() }));
vi.mock('./members', () => ({ MemberService: members }));

import { db } from '../db';
import { agentKey } from '../mist';
import { AgentService } from './agent';

const input = { ownerHash: 'owner-1', name: 'resume-bot', maxPerTx: 1_000_000, dailyLimit: 5_000_000 };

describe('AgentService.create with ENS on', () => {
  beforeEach(() => {
    db().exec('DELETE FROM agents');
    ens.isTaken.mockReset().mockResolvedValue(false);
    ens.register.mockReset();
    members.enabled.mockReset().mockReturnValue(true);
    members.bind.mockReset().mockResolvedValue({});
  });

  it('keeps the agent and its key when its name does not finish, and finishes it on the next create', async () => {
    ens.register.mockRejectedValueOnce(new Error('ENS write reverted'));
    await expect(AgentService.create(input)).rejects.toThrow(/resume-bot is saved, but its ENS name did not finish/);

    const saved = db().prepare('SELECT * FROM agents WHERE name = ?').get('resume-bot') as { address: string; ens_subname: string | null; encrypted_private_key: string };
    expect(saved.ens_subname).toBeNull();
    const key = agentKey(saved);

    ens.register.mockResolvedValueOnce('resume-bot.agent.mistcash.eth');
    // The name is held by the saved agent now, so only that agent can finish it.
    ens.isTaken.mockResolvedValue(true);
    const agent = await AgentService.create(input);
    expect(agent.address).toBe(saved.address);
    expect(agentKey(agent)).toBe(key);
    expect(agent.ens_subname).toBe('resume-bot.agent.mistcash.eth');
    expect(ens.register).toHaveBeenNthCalledWith(2, 'resume-bot', saved.address, expect.any(Object));
    expect(db().prepare('SELECT COUNT(*) AS n FROM agents').get()).toEqual({ n: 1 });
    // The first attempt never reached the binding: only the finished name is bound, to the agent's EOA.
    expect(members.bind).toHaveBeenCalledTimes(1);
    expect(members.bind).toHaveBeenCalledWith('resume-bot.agent.mistcash.eth', saved.address);
  });

  it('keeps the agent and its name when the Hedera binding fails', async () => {
    ens.register.mockResolvedValue('resume-bot.agent.mistcash.eth');
    members.bind.mockRejectedValue(new Error('hedera down'));
    const agent = await AgentService.create(input);
    expect(agent.ens_subname).toBe('resume-bot.agent.mistcash.eth');
  });

  it('binds nothing when the marketplace is not deployed', async () => {
    ens.register.mockResolvedValue('resume-bot.agent.mistcash.eth');
    members.enabled.mockReturnValue(false);
    await AgentService.create(input);
    expect(members.bind).not.toHaveBeenCalled();
  });

  it('refuses a name someone else holds before saving anything', async () => {
    ens.isTaken.mockResolvedValue(true);
    await expect(AgentService.create(input)).rejects.toThrow('resume-bot.agent.mistcash.eth is taken.');
    expect(db().prepare('SELECT COUNT(*) AS n FROM agents').get()).toEqual({ n: 0 });
    expect(ens.register).not.toHaveBeenCalled();
  });

  it('refuses a second agent with a finished name', async () => {
    ens.register.mockResolvedValue('resume-bot.agent.mistcash.eth');
    await AgentService.create(input);
    await expect(AgentService.create(input)).rejects.toThrow('You already have an agent wallet named resume-bot.');
  });
});
