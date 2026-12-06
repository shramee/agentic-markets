// Which of the Customer's one-time keys have funded a Job. Keys are derived in
// order and a hire uses the first one that has not funded, so the spent keys
// are the ones before it. A key's nonce only grows, so once a key is seen
// spent it stays spent: this browser remembers the highest spent index (never
// a key) per Treasury owner and chain, and checks only the keys after it.
import type { StorageAdapter } from '@mistcash/sdk';
import type { Hex, PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { FUNDED_NONCE } from '@/lib/shared/customer-key';

/** Where the highest spent index is kept: the session's store, which is per Treasury owner and chain. */
export type SpentStore = Pick<StorageAdapter, 'get' | 'set'>;

const HIGHEST_SPENT = 'customer-highest-spent';

/** The remembered highest spent index, or -1 when none (or nothing usable) is stored. */
async function rememberedSpent(store?: SpentStore): Promise<number> {
  try {
    const saved = await store?.get(HIGHEST_SPENT);
    return saved && /^\d{1,9}$/.test(saved) ? Number(saved) : -1;
  } catch {
    return -1;
  }
}

/** The first Customer key that has not funded a Job, and its nonce (below `FUNDED_NONCE`, so a hire part way through shows). */
export interface FirstUnspent {
  index: number;
  nonce: number;
}

/**
 * Finds the first key that has not sent its approve and fund, checking
 * onward from the remembered highest spent index, and remembers the new one.
 * A hire that stopped part way leaves its key unspent, so it is found again.
 */
export async function firstUnspentKey(keyOf: (index: number) => Hex, pub: PublicClient, store?: SpentStore): Promise<FirstUnspent> {
  const known = await rememberedSpent(store);
  for (let index = known + 1; ; index++) {
    const nonce = await pub.getTransactionCount({ address: privateKeyToAccount(keyOf(index)).address });
    if (nonce >= FUNDED_NONCE) continue;
    if (index - 1 > known) {
      try {
        await store?.set(HIGHEST_SPENT, String(index - 1));
      } catch {
        // A browser that cannot store it checks every key next time.
      }
    }
    return { index, nonce };
  }
}
