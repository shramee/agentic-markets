import 'server-only';
import { createPublicClient, createWalletClient, erc20Abi, http, parseAbi, type Account, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CORE_ABI, type ChainAdapter, type SentTx } from '@mistcash/sdk';
import { chainOf, fromUnits, toUnits, type TokenInfo } from '@/lib/shared/config';
import { isSpend } from '@/lib/shared/relay';
import { cacheOf } from './cache';
import { env } from './env';

export const coreAbi = parseAbi(CORE_ABI);

let clients: ReturnType<typeof make> | undefined;

function make() {
  const e = env();
  const chain = chainOf({ ...e, explorerUrl: e.explorerUrl });
  const publicClient = createPublicClient({ chain, transport: http(e.rpcUrl), pollingInterval: 1_000 });
  const relayer = privateKeyToAccount(e.relayerKey);
  return { chain, publicClient, relayer };
}

export function mistChain() {
  return (clients ??= make());
}

/** Serializes sends per account so concurrent requests never race a nonce. */
const queues = new Map<string, Promise<unknown>>();

/** Send from `account` and wait for the receipt; logs come back in the SDK's receipt shape. */
export function sendFrom(account: Account, tx: { to: Hex; data?: Hex; value?: bigint; gas?: bigint; gasPrice?: bigint }): Promise<SentTx> {
  const key = account.address.toLowerCase();
  const run = async (): Promise<SentTx> => {
    try {
      return await send();
    } finally {
      // The send moved the account's balances, so the next read of them is fresh.
      forgetBalances(account.address);
    }
  };
  const send = async (): Promise<SentTx> => {
    const { chain, publicClient } = mistChain();
    const wallet = createWalletClient({ chain, transport: http(env().rpcUrl), account });
    const hash = await wallet.sendTransaction(
      tx.gasPrice === undefined
        ? { to: tx.to, data: tx.data, value: tx.value, gas: tx.gas }
        : { to: tx.to, data: tx.data, value: tx.value, gas: tx.gas, gasPrice: tx.gasPrice },
    );
    const r = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (r.status === 'reverted') throw new Error(`Transaction reverted: ${hash}`);
    return {
      hash,
      receipt: {
        transactionHash: hash,
        gasUsed: r.gasUsed,
        status: r.status,
        logs: r.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data })),
      },
    };
  };
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(run);
  queues.set(key, next);
  return next;
}

/** A ChainAdapter whose writes come from `account`, with spends relayed through the RelayRouter. */
export function serverChainAdapter(account: Account): ChainAdapter {
  const { publicClient } = mistChain();
  return {
    readContract: (address, functionName, args) =>
      publicClient.readContract({ address, abi: coreAbi, functionName: functionName as never, args: args as never }),
    sendTransaction: async (tx) => (isSpend(tx.data) ? (await import('./relay')).relaySpend(tx.data) : sendFrom(account, tx)),
    getEvents: (address, eventName, fromBlock = 0n) =>
      publicClient.getLogs({
        address,
        event: coreAbi.find((i) => i.type === 'event' && i.name === eventName) as never,
        fromBlock: fromBlock > env().startBlock ? fromBlock : env().startBlock,
        toBlock: 'latest',
      }) as never,
  };
}

let token: Promise<TokenInfo> | undefined;
/** The token's decimals and symbol, read from its contract once per process. */
export function tokenInfo(): Promise<TokenInfo> {
  return (token ??= (async () => {
    const { publicClient } = mistChain();
    const [decimals, symbol] = await Promise.all([
      publicClient.readContract({ address: env().book.token, abi: erc20Abi, functionName: 'decimals' }),
      publicClient.readContract({ address: env().book.token, abi: erc20Abi, functionName: 'symbol' }),
    ]);
    return { decimals, symbol };
  })().catch((e) => {
    token = undefined;
    throw e;
  }));
}

/** Parse a token amount ("1.25") to base units with the token's own decimals. */
export async function parseToken(amount: string | number): Promise<bigint> {
  return toUnits(amount, (await tokenInfo()).decimals);
}

export async function formatToken(units: bigint | number | string): Promise<string> {
  return fromUnits(units, (await tokenInfo()).decimals);
}

export async function balances(address: Hex) {
  const { publicClient } = mistChain();
  const [usdc, native] = await Promise.all([
    publicClient.readContract({ address: env().book.token, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
    publicClient.getBalance({ address }),
  ]);
  return { usdc, native };
}

const balanceCache = cacheOf<{ usdc: bigint; native: bigint }>('balances', 5_000);

/**
 * `balances`, shared for a few seconds between requests. For displays: a write
 * decides on `balances` itself, and every send from the address drops its entry.
 */
export function cachedBalances(address: Hex) {
  return balanceCache.get(address.toLowerCase(), () => balances(address));
}

/** Drops an address's cached balances after a write that moved them. */
export function forgetBalances(address: string) {
  balanceCache.delete(address.toLowerCase());
}

const timeCache = cacheOf<number>('chain-time', 3_000);

/**
 * The latest block's time in unix seconds, shared for a few seconds. For
 * displays: a write that checks the Escrow's windows reads the block itself.
 */
export function chainTime(): Promise<number> {
  return timeCache.get('latest', async () => Number((await mistChain().publicClient.getBlock()).timestamp));
}
