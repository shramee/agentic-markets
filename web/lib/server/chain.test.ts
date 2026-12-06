import { beforeEach, describe, expect, it, vi } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';

// The viem clients are stubbed so the reads and sends can be counted.
vi.mock('server-only', () => ({}));
const RELAYER = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
vi.mock('./env', () => ({
  env: () => ({
    chainId: 296,
    chainName: 'Hedera Testnet',
    nativeSymbol: 'HBAR',
    rpcUrl: 'http://rpc.invalid',
    explorerUrl: '',
    relayerKey: RELAYER,
    book: { token: '0x246543ec5a18C7A309BBb1a487257F8FDC14d5fB' },
  }),
}));
const rpc = vi.hoisted(() => ({
  readContract: vi.fn(),
  getBalance: vi.fn(),
  getBlock: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  sendTransaction: vi.fn(),
}));
vi.mock('viem', async (orig) => ({
  ...(await orig<typeof import('viem')>()),
  createPublicClient: () => rpc,
  createWalletClient: () => ({ sendTransaction: rpc.sendTransaction }),
}));

import { cacheOf } from './cache';
import { cachedBalances, chainTime, forgetBalances, sendFrom } from './chain';

const alice = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const bob = privateKeyToAccount('0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6');

beforeEach(() => {
  cacheOf('balances', 5_000).clear();
  cacheOf('chain-time', 3_000).clear();
  for (const f of Object.values(rpc)) f.mockReset();
  rpc.readContract.mockResolvedValue(5_000_000n);
  rpc.getBalance.mockResolvedValue(10n ** 18n);
  rpc.getBlock.mockResolvedValue({ timestamp: 1_800_000_000n });
  rpc.sendTransaction.mockResolvedValue('0xabc');
  rpc.waitForTransactionReceipt.mockResolvedValue({ status: 'success', gasUsed: 1n, logs: [] });
});

describe('cachedBalances', () => {
  it('reads an address once for callers that ask within the TTL, in either address case', async () => {
    const [a, b, c] = await Promise.all([cachedBalances(alice.address), cachedBalances(alice.address.toLowerCase() as `0x${string}`), cachedBalances(alice.address)]);
    expect(a).toEqual({ usdc: 5_000_000n, native: 10n ** 18n });
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    await cachedBalances(alice.address);
    expect(rpc.readContract).toHaveBeenCalledTimes(1);
    expect(rpc.getBalance).toHaveBeenCalledTimes(1);
  });

  it('reads each address on its own', async () => {
    await cachedBalances(alice.address);
    await cachedBalances(bob.address);
    expect(rpc.getBalance).toHaveBeenCalledTimes(2);
  });

  it('reads again after the address is forgotten', async () => {
    await cachedBalances(alice.address);
    rpc.readContract.mockResolvedValue(1_000_000n);
    forgetBalances(alice.address);
    expect((await cachedBalances(alice.address)).usdc).toBe(1_000_000n);
  });

  it('reads again after the address sent a transaction, and not for other addresses', async () => {
    await cachedBalances(alice.address);
    await cachedBalances(bob.address);
    rpc.readContract.mockResolvedValue(2_000_000n);
    await sendFrom(alice, { to: bob.address });
    expect((await cachedBalances(alice.address)).usdc).toBe(2_000_000n);
    expect((await cachedBalances(bob.address)).usdc).toBe(5_000_000n);
  });

  it('reads again after a send that failed', async () => {
    await cachedBalances(alice.address);
    rpc.sendTransaction.mockRejectedValue(new Error('insufficient funds'));
    rpc.readContract.mockResolvedValue(0n);
    await expect(sendFrom(alice, { to: bob.address })).rejects.toThrow('insufficient funds');
    expect((await cachedBalances(alice.address)).usdc).toBe(0n);
  });
});

describe('chainTime', () => {
  it('shares one block read between callers within the TTL', async () => {
    expect(await Promise.all([chainTime(), chainTime()])).toEqual([1_800_000_000, 1_800_000_000]);
    await chainTime();
    expect(rpc.getBlock).toHaveBeenCalledTimes(1);
  });
});
