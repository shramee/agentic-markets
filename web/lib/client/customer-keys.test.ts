import { describe, expect, it } from 'vitest';
import type { Address, PublicClient } from 'viem';
import { privateKeyToAddress } from 'viem/accounts';
import type { PublicConfig } from '@/lib/shared/config';
import { customerKey } from '@/lib/shared/customer-key';
import type { JobView } from '@/lib/shared/market-jobs';
import { firstUnspentKey, type SpentStore } from './customer-keys';
import { nextCustomerKey } from './hire';
import { customerJobs, spentKeys } from './jobs';
import { spentKeysHolding } from './shield';

const secret = '1234567890123456789012345678901234567890';
const token = '0x246543ec5a18C7A309BBb1a487257F8FDC14d5fB';
const keyOf = (i: number) => customerKey(secret, i);
const addressOf = (i: number) => privateKeyToAddress(keyOf(i));
const STORED = 'customer-highest-spent';

/** Keys 0..spent-1 sent approve and fund (nonce 2); `partial` is the nonce of the key after them, as a hire that stopped part way leaves it. */
function chain(spent: number, partial = 0, usdc: Record<number, bigint> = {}) {
  const asked: number[] = [];
  const index = (address: Address) => Array.from({ length: 40 }, (_, i) => i).find((i) => addressOf(i).toLowerCase() === address.toLowerCase()) ?? -1;
  const pub = {
    getTransactionCount: async ({ address }: { address: Address }) => {
      const i = index(address);
      asked.push(i);
      return i < spent ? 2 : i === spent ? partial : 0;
    },
    getBalance: async () => 7n,
    readContract: async ({ args }: { args: [Address] }) => usdc[index(args[0])] ?? 0n,
    getBlock: async () => ({ timestamp: 1_800_000_000n }),
  } as unknown as PublicClient;
  return { pub, asked };
}

/** Browser storage as a Map, which a test can look into. */
const memory = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  const store: SpentStore = { get: (k) => data.get(k) ?? null, set: (k, v) => void data.set(k, v) };
  return { store, data };
};

describe('firstUnspentKey', () => {
  it('checks every key from the first when nothing is stored, and stores the highest spent', async () => {
    const { pub, asked } = chain(4);
    const { store, data } = memory();
    expect(await firstUnspentKey(keyOf, pub, store)).toEqual({ index: 4, nonce: 0 });
    expect(asked).toEqual([0, 1, 2, 3, 4]);
    expect(data.get(STORED)).toBe('3');
  });

  it('starts after the stored index, so a known-spent key costs no read', async () => {
    const { pub, asked } = chain(5);
    const { store, data } = memory({ [STORED]: '4' });
    expect(await firstUnspentKey(keyOf, pub, store)).toEqual({ index: 5, nonce: 0 });
    expect(asked).toEqual([5]);
    expect(data.get(STORED)).toBe('4');
  });

  it('checks onward for keys spent since, and stores the new highest', async () => {
    const { pub, asked } = chain(5);
    const { store, data } = memory({ [STORED]: '2' });
    expect((await firstUnspentKey(keyOf, pub, store)).index).toBe(5);
    expect(asked).toEqual([3, 4, 5]);
    expect(data.get(STORED)).toBe('4');
  });

  it('finds the first key when none is spent, and stores nothing', async () => {
    const { pub, asked } = chain(0);
    const { store, data } = memory();
    expect(await firstUnspentKey(keyOf, pub, store)).toEqual({ index: 0, nonce: 0 });
    expect(asked).toEqual([0]);
    expect(data.size).toBe(0);
  });

  it('returns a hire that stopped part way on the same key, every time, and never counts it spent', async () => {
    const { store, data } = memory({ [STORED]: '2' });
    for (const partial of [1, 1, 1]) {
      const { pub } = chain(3, partial); // key 3 approved, not funded
      expect(await firstUnspentKey(keyOf, pub, store)).toEqual({ index: 3, nonce: 1 });
      expect(data.get(STORED)).toBe('2');
    }
    // The resumed hire funds key 3: the next hire takes key 4.
    const { pub, asked } = chain(4);
    expect(await firstUnspentKey(keyOf, pub, store)).toEqual({ index: 4, nonce: 0 });
    expect(asked).toEqual([3, 4]);
    expect(data.get(STORED)).toBe('3');
  });

  it('stops at a part-way key on the first scan too, leaving later keys unread', async () => {
    const { pub, asked } = chain(2, 1);
    expect(await firstUnspentKey(keyOf, pub, memory().store)).toEqual({ index: 2, nonce: 1 });
    expect(asked).toEqual([0, 1, 2]);
  });

  it('stores only the index, never a key', async () => {
    const { pub } = chain(3);
    const { store, data } = memory();
    await firstUnspentKey(keyOf, pub, store);
    expect([...data.entries()]).toEqual([[STORED, '2']]);
    for (const i of [0, 1, 2, 3]) expect(JSON.stringify([...data.values()])).not.toContain(keyOf(i).slice(2));
  });

  it.each([['abc'], ['-3'], [''], ['2.5'], ['1e3'], ['99999999999999999999']])('checks from the first key when the stored value is %j', async (junk) => {
    const { pub, asked } = chain(3);
    expect((await firstUnspentKey(keyOf, pub, memory({ [STORED]: junk }).store)).index).toBe(3);
    expect(asked).toEqual([0, 1, 2, 3]);
  });

  it('works without a store, and when storage throws', async () => {
    const { pub, asked } = chain(2);
    expect((await firstUnspentKey(keyOf, pub)).index).toBe(2);
    expect(asked).toEqual([0, 1, 2]);
    const broken: SpentStore = {
      get: () => {
        throw new Error('storage disabled');
      },
      set: () => {
        throw new Error('quota');
      },
    };
    expect((await firstUnspentKey(keyOf, chain(2).pub, broken)).index).toBe(2);
  });
});

describe('the lists that share it', () => {
  it('spentKeys re-derives the keys before the stored index and reads one key', async () => {
    const { pub, asked } = chain(6);
    const keys = await spentKeys(keyOf, pub, memory({ [STORED]: '5' }).store);
    expect(keys.map((k) => k.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(keys.map((k) => k.privateKey)).toEqual([0, 1, 2, 3, 4, 5].map(keyOf));
    expect(keys.map((k) => k.account.address)).toEqual([0, 1, 2, 3, 4, 5].map(addressOf));
    expect(asked).toEqual([6]);
  });

  it('spentKeys leaves out a key whose hire stopped part way', async () => {
    expect((await spentKeys(keyOf, chain(2, 1).pub, memory({ [STORED]: '1' }).store)).map((k) => k.index)).toEqual([0, 1]);
  });

  it('nextCustomerKey gives the part-way key its balances, and the key after a funded one', async () => {
    const { store } = memory({ [STORED]: '2' });
    const resumed = await nextCustomerKey(keyOf, chain(3, 1, { 3: 4_000_000n }).pub, token, store);
    expect([resumed.index, resumed.nonce, resumed.usdc, resumed.native]).toEqual([3, 1, 4_000_000n, 7n]);
    expect(resumed.privateKey).toBe(keyOf(3));
    const next = await nextCustomerKey(keyOf, chain(4).pub, token, store);
    expect([next.index, next.nonce]).toEqual([4, 0]);
  });

  it('hire and the Jobs list agree on which key is next', async () => {
    const { store } = memory();
    const pub = chain(3).pub;
    const listed = await spentKeys(keyOf, pub, store);
    expect((await nextCustomerKey(keyOf, pub, token, store)).index).toBe(listed.length);
  });

  it('spentKeysHolding finds TestUSDC on spent keys before the stored index, and reads one key', async () => {
    const { pub, asked } = chain(6, 0, { 1: 2_500_000n, 6: 9n });
    const held = await spentKeysHolding(keyOf, pub, token, memory({ [STORED]: '5' }).store);
    expect(held.map((k) => [k.index, k.usdc])).toEqual([[1, 2_500_000n]]);
    expect(asked).toEqual([6]);
  });
});

describe('customerJobs', () => {
  const config = { book: { token }, market: { escrow: '0x00000000000000000000000000000000000000E1' } } as unknown as PublicConfig;
  const job = (customer: string) => ({ id: String(Array.from({ length: 10 }, (_, i) => i).find((i) => addressOf(i).toLowerCase() === customer.toLowerCase()) ?? 99), customer }) as unknown as JobView;

  it('asks the chain for one key when the count is stored, and loads each key’s Job and balances together', async () => {
    const { pub, asked } = chain(3, 0, { 0: 1n, 1: 2n, 2: 3n });
    const api = (async (path: string) => ({ jobs: [job(path.split('customer=')[1].split('&')[0])] })) as <T>(path: string) => Promise<T>;
    const { store, data } = memory();
    const first = await customerJobs(config, pub, keyOf, api, store);
    expect(first.jobs.map((j) => j.key.index).sort()).toEqual([0, 1, 2]);
    expect(first.jobs.map((j) => j.usdc).sort()).toEqual([1n, 2n, 3n]);
    expect(first.now).toBe(1_800_000_000);
    expect(asked).toEqual([0, 1, 2, 3]);
    expect(data.get(STORED)).toBe('2');

    asked.length = 0;
    await customerJobs(config, pub, keyOf, api, store);
    expect(asked).toEqual([3]);
  });

  it('starts every key’s reads before any finishes', async () => {
    const { pub } = chain(3);
    const open: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const api = (async (path: string) => {
      open.push(path);
      await gate;
      return { jobs: [] };
    }) as <T>(path: string) => Promise<T>;
    const run = customerJobs(config, pub, keyOf, api, memory({ [STORED]: '2' }).store);
    await new Promise((r) => setTimeout(r, 20));
    expect(open).toHaveLength(3);
    release();
    await run;
  });
});
