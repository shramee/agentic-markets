// The browser ChainAdapter: reads and logs through the RPC, writes through the
// user's wallet, and spends and joins through the relayer, so the user's
// address never signs them.
import { parseAbi, type Hex, type PublicClient, type WalletClient } from 'viem';
import { CORE_ABI, type ChainAdapter, type SentTx } from '@mistcash/sdk';
import { relayedCall } from '@/lib/shared/relay';

const abi = parseAbi(CORE_ABI);

export async function relay(tx: { to: Hex; data: Hex }): Promise<SentTx> {
  const res = await fetch('/api/relay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(tx) });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? 'The relayer refused the transaction.');
  const sent = body as SentTx;
  return { ...sent, receipt: { ...sent.receipt, gasUsed: sent.receipt.gasUsed === undefined ? undefined : BigInt(sent.receipt.gasUsed) } };
}

export function browserChain(publicClient: PublicClient, wallet: WalletClient, account: Hex, startBlock: bigint): ChainAdapter {
  return {
    readContract: (address, functionName, args) =>
      publicClient.readContract({ address, abi, functionName: functionName as never, args: args as never }),
    sendTransaction: async (tx) => {
      if (relayedCall(tx.data)) return relay(tx);
      const hash = await wallet.sendTransaction({ account, chain: wallet.chain, to: tx.to, data: tx.data, value: tx.value });
      const r = await publicClient.waitForTransactionReceipt({ hash });
      return { hash, receipt: { transactionHash: hash, gasUsed: r.gasUsed, status: r.status, logs: r.logs } };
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
