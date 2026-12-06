import { encodeAbiParameters, encodeEventTopics, erc20Abi, parseAbi, type Hex } from 'viem';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The route's own logic is under test: the chain, the database and the services behind it are stubbed.
vi.mock('server-only', () => ({}));
const token: Hex = '0x246543ec5a18C7A309BBb1a487257F8FDC14d5fB';
const router: Hex = '0xC25B5Dbb777d7aA7dAaC18E2CA257556Defb1D12';
vi.mock('@/lib/server/env', () => ({ env: () => ({ book: { token }, relay: { router } }) }));
const chain = vi.hoisted(() => ({ receipt: vi.fn(), forget: vi.fn() }));
vi.mock('@/lib/server/chain', () => ({ mistChain: () => ({ publicClient: { getTransactionReceipt: chain.receipt } }), forgetBalances: chain.forget }));
const logged = vi.hoisted(() => ({ has: vi.fn() }));
vi.mock('@/lib/server/db', () => ({ db: () => ({ prepare: () => ({ get: logged.has }) }) }));
const agents = vi.hoisted(() => ({ get: vi.fn(), log: vi.fn() }));
vi.mock('@/lib/server/services/agent', () => ({ AgentService: agents }));
vi.mock('@/lib/server/secrets', () => ({ sha256: (s: string) => s }));
vi.mock('@/lib/server/services/keys', () => ({ KeyService: {} }));
vi.mock('@/lib/server/services/payments', () => ({ PolicyError: class extends Error {} }));

import * as route from './[id]/fund/route';

const agent: Hex = '0x1a96000000000000000000000000000000001f2b';
const relayer: Hex = '0x83f188a7ab0bf25c7e8d688fb70cc273d4dd01b6';
const key = 'k'.repeat(32);
const txHash: Hex = `0x${'ab'.repeat(32)}`;
const relayedAbi = parseAbi(['event Relayed(address indexed finalRecipient, address indexed relayer, uint256 withdrawn, uint256 swapped, uint256 nativeOut, uint256 relayerFee)']);

const relayed = (nativeOut: bigint, relayerFee: bigint) => ({
  address: router,
  topics: encodeEventTopics({ abi: relayedAbi, eventName: 'Relayed', args: { finalRecipient: agent, relayer } }),
  data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [4_000_000n, 4_000_000n, nativeOut, relayerFee]),
});
const transfer = (value: bigint) => ({
  address: token,
  topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: router, to: agent } }),
  data: encodeAbiParameters([{ type: 'uint256' }], [value]),
});

const post = () =>
  route.POST(new Request('http://x/api/agents/a1/fund', { method: 'POST', headers: { 'x-console-key': key }, body: JSON.stringify({ txHash }) }), { params: Promise.resolve({ id: 'a1' }) });

beforeEach(() => {
  agents.get.mockReset().mockReturnValue({ id: 'a1', owner_hash: key, address: agent });
  agents.log.mockReset();
  chain.receipt.mockReset();
  chain.forget.mockReset();
  logged.has.mockReset().mockReturnValue(undefined);
});

describe('POST /api/agents/:id/fund', () => {
  it('logs a gas-only top-up as a fund of 0 tokens', async () => {
    chain.receipt.mockResolvedValue({ logs: [relayed(5_000n, 3_800n)] });
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ amount: '0', native: '1200' });
    expect(agents.log).toHaveBeenCalledWith('a1', 'fund', 'MIST treasury', 0, txHash);
    expect(chain.forget).toHaveBeenCalledWith(agent);
  });

  it('logs the tokens a top-up paid, with the gas', async () => {
    chain.receipt.mockResolvedValue({ logs: [transfer(10_000_000n), relayed(5_000n, 3_800n)] });
    const res = await post();
    expect(await res.json()).toEqual({ amount: '10000000', native: '1200' });
    expect(agents.log).toHaveBeenCalledWith('a1', 'fund', 'MIST treasury', 10_000_000, txHash);
  });

  it('refuses a transaction that paid the agent wallet nothing', async () => {
    chain.receipt.mockResolvedValue({ logs: [] });
    const res = await post();
    expect(res.status).toBe(400);
    expect(agents.log).not.toHaveBeenCalled();
  });

  it('logs a transaction once', async () => {
    logged.has.mockReturnValue({ 1: 1 });
    const res = await post();
    expect(res.status).toBe(409);
    expect(chain.receipt).not.toHaveBeenCalled();
    expect(agents.log).not.toHaveBeenCalled();
  });
});
