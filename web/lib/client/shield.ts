// Refunds and split Rulings pay a Job's one-time Customer key. This sweeps the
// TestUSDC left on every spent key (one that sent its approve and fund
// transactions) back into the Treasury: the key itself deposits into MIST,
// paying its own gas, so no relay is involved and the chain sees an unrelated
// address depositing. A key that has not funded a Job yet is never swept: the
// next hire resumes it, and reusing a key that held a refund would link Jobs.
import { createWalletClient, erc20Abi, http, parseAbi, type Address, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { CORE_ABI, type ChainAdapter } from '@mistcash/sdk';
import { chainOf, type PublicConfig } from '@/lib/shared/config';
import { nextCustomerKey } from './hire';
import type { MistTreasuryService } from './treasury';

const coreAbi = parseAbi(CORE_ABI);

/** A spent Customer key that still holds TestUSDC. */
export interface HeldKey {
  index: number;
  account: PrivateKeyAccount;
  usdc: bigint;
  native: bigint;
}

/** What shielding one key did. */
export interface Shielded {
  index: number;
  address: Address;
  /** The TestUSDC deposited, base units. */
  amount: bigint;
  /** The key's deposit into MIST; null when it failed. */
  depositTx: Hex | null;
  error?: string;
}

/**
 * Every spent Customer key holding TestUSDC. Keys are derived in order and
 * hires use the first unspent one, so the spent keys are exactly those before
 * the next hire's key.
 */
export async function spentKeysHolding(keyOf: (index: number) => Hex, pub: PublicClient, token: Address): Promise<HeldKey[]> {
  const { index: next } = await nextCustomerKey(keyOf, pub, token);
  const held = await Promise.all(
    Array.from({ length: next }, async (_, index) => {
      const account = privateKeyToAccount(keyOf(index));
      const usdc = await pub.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] });
      return usdc > 0n ? { index, account, usdc, native: await pub.getBalance({ address: account.address }) } : null;
    }),
  );
  return held.filter((k): k is HeldKey => k !== null);
}

/**
 * Sends a transaction that builds on the one before it (a deposit after its
 * approve). Hashio can answer the gas estimate from a node that has not yet
 * seen the previous receipt's state, so the estimate reverts and nothing is
 * sent: that is retried a few times, a few seconds apart. Any other error, or
 * a revert that persists, is thrown.
 */
export async function sendAfterPrevious(send: () => Promise<Hex>, opts: { tries?: number; delayMs?: number } = {}): Promise<Hex> {
  const { tries = 5, delayMs = 3_000 } = opts;
  for (let attempt = 1; ; attempt++) {
    try {
      return await send();
    } catch (e) {
      if (attempt >= tries || !/revert/i.test((e as Error).message ?? '')) throw e;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

/** A ChainAdapter whose writes are the key's own transactions, signed locally and paid from its balance. */
export function keyChain(config: PublicConfig, pub: PublicClient, account: PrivateKeyAccount, onSent?: (hash: Hex) => void): ChainAdapter {
  const wallet = createWalletClient({ account, chain: chainOf(config), transport: http(config.rpcUrl) });
  return {
    readContract: (address, functionName, args) => pub.readContract({ address, abi: coreAbi, functionName: functionName as never, args: args as never }),
    sendTransaction: async ({ to, data, value }) => {
      const hash = await sendAfterPrevious(() => wallet.sendTransaction({ to, data, value }));
      onSent?.(hash);
      const r = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
      return { hash, receipt: { transactionHash: hash, gasUsed: r.gasUsed, status: r.status, logs: r.logs } };
    },
  };
}

export const shieldStage = (index: number) => `Shielding Customer key #${index}`;

/**
 * Shield all the TestUSDC on each of `keys` into the Treasury, one key after
 * another. A key that cannot (no gas, below the reserve's minimum) is reported
 * and the rest go on.
 */
export async function shieldKeys(opts: {
  config: PublicConfig;
  pub: PublicClient;
  treasury: MistTreasuryService;
  keys: HeldKey[];
  step: (stage: string) => void;
}): Promise<Shielded[]> {
  const { config, pub, treasury, step } = opts;
  const done: Shielded[] = [];
  for (const key of opts.keys) {
    step(shieldStage(key.index));
    const sent: Hex[] = [];
    const result = { index: key.index, address: key.account.address, amount: key.usdc };
    try {
      await treasury.shieldFrom(keyChain(config, pub, key.account, (h) => sent.push(h)), key.usdc);
      done.push({ ...result, depositTx: sent[sent.length - 1] });
    } catch (e) {
      done.push({ ...result, depositTx: null, error: (e as { shortMessage?: string }).shortMessage ?? (e as Error).message });
    }
  }
  return done;
}
