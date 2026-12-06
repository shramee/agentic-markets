import { describe, expect, it } from 'vitest';
import type { Address, PublicClient } from 'viem';
import { customerKey } from '@/lib/shared/customer-key';
import { sendAfterPrevious, spentKeysHolding } from './shield';
import { privateKeyToAddress } from 'viem/accounts';

const secret = '1234567890123456789012345678901234567890';
const token = '0x246543ec5a18C7A309BBb1a487257F8FDC14d5fB';
const keyOf = (i: number) => customerKey(secret, i);
const addressOf = (i: number) => privateKeyToAddress(keyOf(i));

/** A chain read as the RPC reports it: per-address nonce, TestUSDC and native balances. */
function chain(keys: Record<number, { nonce: number; usdc?: bigint; native?: bigint }>) {
  const at = (address: Address) => {
    const i = Object.keys(keys).map(Number).find((n) => addressOf(n).toLowerCase() === address.toLowerCase());
    return keys[i ?? -1] ?? { nonce: 0 };
  };
  return {
    getTransactionCount: async ({ address }: { address: Address }) => at(address).nonce,
    getBalance: async ({ address }: { address: Address }) => at(address).native ?? 0n,
    readContract: async ({ args }: { args: [Address] }) => at(args[0]).usdc ?? 0n,
  } as unknown as PublicClient;
}

describe('spentKeysHolding', () => {
  it('finds TestUSDC left on spent keys, after a refund or after a fund that reverted', async () => {
    const pub = chain({
      0: { nonce: 2, usdc: 2_500_000n, native: 1_600_000_000_000_000_000n }, // refunded
      1: { nonce: 2 }, // delivered and released: nothing left
      2: { nonce: 3, usdc: 1n, native: 5n }, // spent, with a stray unit
      3: { nonce: 2, usdc: 4_000_000n }, // approved, then fund reverted
    });
    const held = await spentKeysHolding(keyOf, pub, token);
    expect(held.map((k) => [k.index, k.usdc, k.native])).toEqual([
      [0, 2_500_000n, 1_600_000_000_000_000_000n],
      [2, 1n, 5n],
      [3, 4_000_000n, 0n],
    ]);
    expect(held[0].account.address).toBe(addressOf(0));
  });

  it('leaves the key a hire will use, even when it holds TestUSDC', async () => {
    const pub = chain({
      0: { nonce: 2, usdc: 1_000_000n },
      1: { nonce: 1, usdc: 2_500_000n }, // approved, not funded: the next hire resumes it
      2: { nonce: 2, usdc: 9_000_000n }, // never reached: a hire picks key 1 first
    });
    expect((await spentKeysHolding(keyOf, pub, token)).map((k) => k.index)).toEqual([0]);
  });

  it('finds nothing before the first hire', async () => {
    expect(await spentKeysHolding(keyOf, chain({}), token)).toEqual([]);
  });
});

describe('sendAfterPrevious', () => {
  it('retries a send whose gas estimate reverted on stale state, then returns its hash', async () => {
    let calls = 0;
    const send = async () => {
      if (++calls < 3) throw new Error('Execution reverted with reason: TestUSDC: allowance.');
      return '0xabc' as const;
    };
    await expect(sendAfterPrevious(send, { delayMs: 0 })).resolves.toBe('0xabc');
    expect(calls).toBe(3);
  });

  it('throws a revert that persists after the last try', async () => {
    let calls = 0;
    const send = async (): Promise<`0x${string}`> => {
      calls++;
      throw new Error('execution reverted');
    };
    await expect(sendAfterPrevious(send, { tries: 2, delayMs: 0 })).rejects.toThrow('execution reverted');
    expect(calls).toBe(2);
  });

  it('throws any other error at once', async () => {
    let calls = 0;
    const send = async (): Promise<`0x${string}`> => {
      calls++;
      throw new Error('insufficient funds for gas');
    };
    await expect(sendAfterPrevious(send, { delayMs: 0 })).rejects.toThrow('insufficient funds');
    expect(calls).toBe(1);
  });
});
