// The browser ChainAdapter: reads and logs through the RPC, writes through the
// connected wallet (switched to the deployment's chain first), and spends
// through the relayer, so the user's address never signs them.
import { parseAbi, type Hex, type PublicClient } from 'viem';
import type { Config } from 'wagmi';
import { getAccount, sendTransaction, switchChain } from 'wagmi/actions';
import { CORE_ABI, type ChainAdapter, type SentTx } from '@mistcash/sdk';
import { isSpend, type RelayQuote } from '@/lib/shared/relay';

const abi = parseAbi(CORE_ABI);

/** What the wallet is doing right now, for the task bar. */
export type WalletStatus = { kind: 'switching' } | { kind: 'confirm' } | { kind: 'mining'; hash: Hex } | null;

/** What to quote: a withdrawal paying `recipient` `gas` (native, display units), or a fee withdrawal for a private send. */
export type QuoteFor = { recipient: Hex; gas?: string } | { privateSend: true };

/** The relayer's terms for one relayed withdrawal. */
export async function quoteRelay(params: QuoteFor): Promise<RelayQuote> {
  const res = await fetch('/api/relay/quote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? 'The relayer gave no quote.');
  return body as RelayQuote;
}

let credit: string | undefined;
/** The next relayed private send is paid by the fee withdrawal with this payload. */
export function payNextSendWith(payload: string) {
  credit = payload;
}

export async function relay(tx: { to: Hex; data: Hex }): Promise<SentTx> {
  const withCredit = { ...tx, credit };
  credit = undefined;
  const res = await fetch('/api/relay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(withCredit) });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? 'The relayer refused the transaction.');
  const sent = body as SentTx;
  return { ...sent, receipt: { ...sent.receipt, gasUsed: sent.receipt.gasUsed === undefined ? undefined : BigInt(sent.receipt.gasUsed) } };
}

/**
 * Sends a transaction that builds on the one before it (a fund or a deposit
 * after its approve, a Provider's step after the Customer's). Hashio can answer the gas estimate from a node that has not yet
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

/** Switch the connected wallet to `chainId`, adding the network if the wallet lacks it. */
export async function ensureChain(wagmi: Config, chainId: number) {
  if (getAccount(wagmi).chainId === chainId) return;
  await switchChain(wagmi, { chainId });
}

export function browserChain(opts: {
  wagmi: Config;
  publicClient: PublicClient;
  account: Hex;
  chainId: number;
  startBlock: bigint;
  onWallet: (s: WalletStatus) => void;
}): ChainAdapter {
  const { wagmi, publicClient, account, chainId, startBlock, onWallet } = opts;
  return {
    readContract: (address, functionName, args) =>
      publicClient.readContract({ address, abi, functionName: functionName as never, args: args as never }),
    sendTransaction: async (tx) => {
      if (isSpend(tx.data)) return relay(tx);
      try {
        if (getAccount(wagmi).chainId !== chainId) {
          onWallet({ kind: 'switching' });
          await ensureChain(wagmi, chainId);
        }
        onWallet({ kind: 'confirm' });
        const hash = await sendTransaction(wagmi, { account, chainId, to: tx.to, data: tx.data, value: tx.value });
        onWallet({ kind: 'mining', hash });
        const r = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
        return { hash, receipt: { transactionHash: hash, gasUsed: r.gasUsed, status: r.status, logs: r.logs } };
      } finally {
        onWallet(null);
      }
    },
    getEvents: (address, eventName, fromBlock = 0n) =>
      publicClient.getLogs({
        address,
        event: abi.find((i) => i.type === 'event' && i.name === eventName) as never,
        fromBlock: fromBlock > startBlock ? fromBlock : startBlock,
        toBlock: 'latest',
      }) as Promise<Array<{ args: Record<string, unknown> }>>,
  };
}
