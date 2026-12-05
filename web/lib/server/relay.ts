// The relayer's side of a relayed spend. A quote fixes an order: the
// relayer's fee (its max gas cost plus its cut) and any gas bought for the
// recipient, both in native currency, and the most of the withdrawn token the
// Uniswap swap may spend on them. The proof binds the order as `txPayload`;
// the relayer submits only spends that bind an order it quoted.
import 'server-only';
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  formatUnits,
  keccak256,
  parseAbi,
  parseUnits,
  zeroAddress,
  type Hex,
} from 'viem';
import type { SentTx } from '@mistcash/sdk';
import { orderOf, type RelayOrder, type RelayQuote } from '@/lib/shared/relay';
import { coreAbi, mistChain, sendFrom } from './chain';
import { db } from './db';
import { env } from './env';

export const routerAbi = parseAbi([
  'struct Order { address recipient; address relayer; uint256 fee; uint256 gas; uint256 maxIn; uint256 deadline; }',
  'function relay(uint256[8] proof, uint256[14] input, uint256[] auditorCommitments, Order order)',
  'function poolKey() view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks))',
]);

const quoterAbi = parseAbi([
  'struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }',
  'struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }',
  'function quoteExactOutputSingle(QuoteExactSingleParams params) returns (uint256 amountIn, uint256 gasEstimate)',
]);

const orderParams = [
  {
    type: 'tuple',
    components: [
      { name: 'recipient', type: 'address' },
      { name: 'relayer', type: 'address' },
      { name: 'fee', type: 'uint256' },
      { name: 'gas', type: 'uint256' },
      { name: 'maxIn', type: 'uint256' },
      { name: 'deadline', type: 'uint256' },
    ],
  },
] as const;

/** A quote stays good this long: proving takes well under a minute. */
const QUOTE_TTL = 600;

/** RelayRouter.payload: 248 bits of keccak(chainid, router, order). */
export function payloadOf(order: RelayOrder): bigint {
  const e = env();
  const enc = encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'address' }, ...orderParams],
    [BigInt(e.chainId), e.relay.router, order],
  );
  return BigInt(keccak256(enc)) >> 8n;
}

let poolKey: Promise<{ currency0: Hex; currency1: Hex; fee: number; tickSpacing: number; hooks: Hex }> | undefined;
function routerPoolKey() {
  return (poolKey ??= mistChain()
    .publicClient.readContract({ address: env().relay.router, abi: routerAbi, functionName: 'poolKey' })
    .catch((e) => {
      poolKey = undefined;
      throw e;
    }));
}

/** Token units Uniswap asks for exactly `out` native (EVM units), at the pool's current price. */
async function tokenFor(out: bigint): Promise<bigint> {
  if (out === 0n) return 0n;
  const { result } = await mistChain().publicClient.simulateContract({
    address: env().relay.quoter,
    abi: quoterAbi,
    functionName: 'quoteExactOutputSingle',
    args: [{ poolKey: await routerPoolKey(), zeroForOne: false, exactAmount: out, hookData: '0x' }],
  });
  return result[0];
}

/** Wei per EVM native unit (10^10 on Hedera, where the RPC counts weibars and the EVM tinybars). */
const weiPerUnit = () => 10n ** BigInt(18 - env().nativeEvmDecimals);
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** An error the route handler answers as a 400. */
const refused = (message: string) => Object.assign(new Error(message), { status: 400 });

const kvKey = (payload: bigint) => `relay-quote:${payload}`;

/**
 * Quote a relayed spend: its withdrawal goes to the router, which pays
 * `recipient` (or, for a fee-only spend, nobody) `gas` native and the rest of
 * the token. `gas` is in display units ("2" HBAR).
 */
export async function quoteRelay(opts: { recipient: Hex | null; gas?: string }): Promise<RelayQuote> {
  const e = env();
  const { publicClient, relayer } = mistChain();
  const gas = opts.recipient && opts.gas ? parseUnits(opts.gas, e.nativeEvmDecimals) : 0n;
  if (gas < 0n) throw refused('Gas must not be negative.');
  const gasPrice = await publicClient.getGasPrice();
  const maxCost = e.relay.gasLimit * gasPrice;
  const fee = ceilDiv((maxCost * BigInt(10_000 + e.relay.cutBps)) / 10_000n, weiPerUnit());
  const [totalIn, feeIn] = await Promise.all([tokenFor(fee + gas), tokenFor(fee)]);
  const maxIn = (totalIn * BigInt(10_000 + e.relay.slippageBps)) / 10_000n + 1n;
  const order: RelayOrder = {
    recipient: opts.recipient ?? zeroAddress,
    relayer: relayer.address,
    fee,
    gas,
    maxIn,
    deadline: BigInt(Math.floor(Date.now() / 1000) + QUOTE_TTL),
  };
  const payload = payloadOf(order);
  const quote: RelayQuote = {
    router: e.relay.router,
    order: { ...order, fee: String(fee), gas: String(gas), maxIn: String(maxIn), deadline: String(order.deadline) },
    payload: String(payload),
    gasLimit: String(e.relay.gasLimit),
    gasPrice: String(gasPrice),
    cutBps: e.relay.cutBps,
    feeNative: formatUnits(fee, e.nativeEvmDecimals),
    gasNative: formatUnits(gas, e.nativeEvmDecimals),
    feeIn: String(feeIn),
    gasIn: String(totalIn - feeIn),
  };
  db()
    .prepare(`DELETE FROM kv WHERE key LIKE 'relay-quote:%' AND CAST(json_extract(value, '$.order.deadline') AS INTEGER) < ?`)
    .run(Math.floor(Date.now() / 1000));
  db()
    .prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(kvKey(payload), JSON.stringify(quote));
  return quote;
}

/**
 * Submit a `handleZkp` spend through the router, under the order its proof
 * binds. Refuses spends that bind no live quote of this relayer's.
 */
export async function relaySpend(data: Hex): Promise<SentTx> {
  const e = env();
  const { publicClient, relayer } = mistChain();
  const { functionName, args } = decodeFunctionData({ abi: coreAbi, data });
  if (functionName !== 'handleZkp') throw refused('The relayer only submits Chamber spends.');
  const [proof, input, commitments] = args as unknown as [readonly bigint[], readonly bigint[], readonly bigint[]];
  const payload = input[10];
  const row = db().prepare('SELECT value FROM kv WHERE key = ?').get(kvKey(payload)) as { value: string } | undefined;
  if (!row) throw refused('This spend binds no quote from this relayer: quote the relay before proving.');
  const quote = JSON.parse(row.value) as RelayQuote;
  const order = orderOf(quote);
  if (order.deadline < BigInt(Math.floor(Date.now() / 1000))) throw refused('The relay quote expired: spend again.');
  const call = {
    to: e.relay.router,
    data: encodeFunctionData({
      abi: routerAbi,
      functionName: 'relay',
      args: [proof as never, input as never, commitments, order],
    }),
    gas: BigInt(quote.gasLimit),
    gasPrice: BigInt(quote.gasPrice),
  };
  // Simulate first: a failing proof costs the relayer nothing.
  await publicClient.call({ account: relayer, ...call }).catch((err) => {
    throw refused(`The spend would revert: ${(err as Error).message.split('\n')[0]}`);
  });
  const sent = await sendFrom(relayer, call);
  db().prepare('DELETE FROM kv WHERE key = ?').run(kvKey(payload));
  return sent;
}
