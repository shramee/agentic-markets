import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('./env', () => ({ env: () => ({ databasePath: ':memory:', keySecret: 'test-secret-test-secret-test-secret' }) }));
const agents = vi.hoisted(() => ({ listForOwner: vi.fn(), forHost: vi.fn() }));
const keys = vi.hoisted(() => ({ owner: vi.fn() }));
const providers = vi.hoisted(() => ({ job: vi.fn() }));
vi.mock('./services/agent', () => ({ AgentService: agents }));
vi.mock('./services/keys', () => ({ KeyService: keys }));
vi.mock('./services/market-provider', () => ({ ProviderService: providers }));
vi.mock('./services/payments', () => ({ PolicyError: class extends Error {} }));

import { db, now } from './db';
import { agentProviderJob, callerMembers, callerProvider } from './market-auth';
import { sha256 } from './secrets';

const key = 'a'.repeat(64);
const owner = sha256(key);
const req = () => new Request('http://x/api/market/services', { headers: { 'x-console-key': key } });
const claim = (name: string, ownerHash: string) =>
  db().prepare('INSERT INTO member_names (name, owner_hash, member_address, created_at) VALUES (?, ?, ?, ?)').run(name, ownerHash, '0x0', now());

describe('callerMembers for the console', () => {
  beforeEach(() => {
    db().exec('DELETE FROM member_names');
    agents.listForOwner.mockReset().mockReturnValue([]);
  });

  it('is empty before the owner holds any name', async () => {
    expect(await callerMembers(req())).toEqual([]);
  });

  it("counts the owner's own Member name", async () => {
    claim('alice.agent.mistcash.eth', owner);
    expect(await callerMembers(req())).toEqual(['alice.agent.mistcash.eth']);
  });

  it("lists the owner's name before their agents' names and skips unnamed agents", async () => {
    claim('alice.agent.mistcash.eth', owner);
    agents.listForOwner.mockReturnValue([{ ens_subname: 'bot.agent.mistcash.eth' }, { ens_subname: null }]);
    expect(await callerMembers(req())).toEqual(['alice.agent.mistcash.eth', 'bot.agent.mistcash.eth']);
  });

  it("does not count another owner's name", async () => {
    claim('bob.agent.mistcash.eth', sha256('b'.repeat(64)));
    expect(await callerMembers(req())).toEqual([]);
  });
});

describe('callerProvider', () => {
  const address = '0x05D0207946eF6eaDF5E7b5227BB1f61150bA70Ad';

  beforeEach(() => agents.listForOwner.mockReset());

  it("returns the owner's agent whose address the Job names, in any letter case", async () => {
    agents.listForOwner.mockReturnValue([{ address: '0x1111111111111111111111111111111111111111', ens_subname: 'a.agent.mistcash.eth' }, { address, ens_subname: 'b.agent.mistcash.eth' }]);
    expect((await callerProvider(req(), address.toLowerCase())).ens_subname).toBe('b.agent.mistcash.eth');
  });

  it("refuses another owner's Job with 403", async () => {
    agents.listForOwner.mockReturnValue([{ address: '0x1111111111111111111111111111111111111111', ens_subname: 'a.agent.mistcash.eth' }]);
    await expect(callerProvider(req(), address)).rejects.toMatchObject({ status: 403 });
  });

  it('refuses an owner with no agents', async () => {
    agents.listForOwner.mockReturnValue([]);
    await expect(callerProvider(req(), address)).rejects.toMatchObject({ status: 403 });
  });
});

describe('agentProviderJob', () => {
  const agentReq = () => new Request('http://x/api/mcp/provider/jobs/9/accept', { headers: { authorization: 'Bearer mist_ak_x', 'x-agent-device': 'd', 'x-agent-path': 'p' } });

  beforeEach(() => {
    keys.owner.mockReset().mockReturnValue('owner');
    agents.forHost.mockReset().mockReturnValue({ address: '0x1', ens_subname: 'bot.agent.mistcash.eth' });
    providers.job.mockReset().mockResolvedValue({ id: '9' });
  });

  it('returns the calling Agent and the Job', async () => {
    const r = await agentProviderJob(agentReq(), '9');
    expect(r).toMatchObject({ agent: { ens_subname: 'bot.agent.mistcash.eth' }, job: { id: '9' } });
    expect(providers.job).toHaveBeenCalledWith('9');
  });

  it('refuses a console key: only an Agent with an API key calls the MCP routes', async () => {
    await expect(agentProviderJob(req(), '9')).rejects.toMatchObject({ status: 401 });
    expect(providers.job).not.toHaveBeenCalled();
  });

  it('refuses an Agent with no Member name, without reading the Job', async () => {
    agents.forHost.mockReturnValue({ address: '0x1', ens_subname: null });
    await expect(agentProviderJob(agentReq(), '9')).rejects.toMatchObject({ status: 403, message: expect.not.stringMatching(/console/) });
    expect(providers.job).not.toHaveBeenCalled();
  });
});
