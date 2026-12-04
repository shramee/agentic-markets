import 'server-only';
import { createPublicClient, createWalletClient, erc20Abi, http, parseAbi, type Account, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CORE_ABI, type ChainAdapter, type SentTx } from '@mistcash/sdk';
import { chainOf } from '@/lib/shared/config';
import { relayedCall } from '@/lib/shared/relay';
import { env } from './env';

export const coreAbi = parseAbi(CORE_ABI);
export const faucetAbi = parseAbi(['function faucet(address to, uint256 amount)']);

let clients: ReturnType<typeof make> | undefined;

function make() {
  const e = env();
  const chain = chainOf({ ...e, explorerUrl: e.explorerUrl });
  const publicClient = createPublicClient({ chain, transport: http(e.rpcUrl) });
  const relayer = privateKeyToAccount(e.relayerKey);
  return { chain, publicClient, relayer };
}

export function mistChain() {
  return (clients ??= make());
}

/** Serializes sends per account so concurrent requests never race a nonce. */
const queues = new Map<string, Promise<unknown>>();

/** Send from `account` and wait for the receipt; logs come back in the SDK's receipt shape. */
export function sendFrom(account: Account, tx: { to: Hex; data?: Hex; value?: bigint }): Promise<SentTx> {
  const key = account.address.toLowerCase();
  const run = async (): Promise<SentTx> => {
    const { chain, publicClient } = mistChain();
    const wallet = createWalletClient({ chain, transport: http(env().rpcUrl), account });
    const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value });
    const r = await publicClient.waitForTransactionReceipt({ hash });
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

/** A ChainAdapter whose writes come from `account`, with spends and joins relayed. */
export function serverChainAdapter(account: Account): ChainAdapter {
  const { publicClient, relayer } = mistChain();
  return {
    readContract: (address, functionName, args) =>
      publicClient.readContract({ address, abi: coreAbi, functionName: functionName as never, args: args as never }),
    sendTransaction: (tx) => sendFrom(relayedCall(tx.data) ? relayer : account, tx),
    getEvents: (address, eventName, fromBlock = 0n) =>
      publicClient.getLogs({
        address,
        event: coreAbi.find((i) => i.type === 'event' && i.name === eventName) as never,
        fromBlock: fromBlock > env().startBlock ? fromBlock : env().startBlock,
        toBlock: 'latest',
      }) as never,
  };
}

export async function balances(address: Hex) {
  const { publicClient } = mistChain();
  const [usdc, native] = await Promise.all([
    publicClient.readContract({ address: env().book.token, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
    publicClient.getBalance({ address }),
  ]);
  return { usdc, native };
}
