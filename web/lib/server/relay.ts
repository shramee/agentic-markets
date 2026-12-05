// The relayer's side of a relayed spend (docs/relay-middleware.md). A quote
// fixes the terms a withdrawal binds as `txPayload`: `relayerFee` (its max
// gas cost plus its cut, in native), `swapToFeeAmount` (the withdrawn token
// the RelayRouter sells for that fee and any gas for the recipient) and
// `finalRecipient`. The relayer submits only withdrawals whose payload
// matches terms it quoted. A private send does not withdraw: it pays with a
// fee withdrawal first, which leaves the relayer a credit for one private send.
import 'server-only';
import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, formatUnits, keccak256, parseAbi, parseUnits, type Hex } from 'viem';
import type { SentTx } from '@mistcash/sdk';
import { termsOf, type RelayQuote, type RelayTerms } from '@/lib/shared/relay';
import { coreAbi, mistChain, sendFrom } from './chain';
import { db } from './db';
import { env } from './env';

export const routerAbi = parseAbi([
  'function relay(uint256[8] proof, uint256[14] input, uint256[] auditorCommitments, uint256 swapToFeeAmount, uint256 relayerFee, address finalRecipient)',
  'function poolKey() view returns ((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks))',
]);

const quoterAbi = parseAbi([
  'struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }',
  'struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }',
  'function quoteExactOutputSingle(QuoteExactSingleParams params) returns (uint256 amountIn, uint256 gasEstimate)',
]);

/** A quote stays on file this long: proving takes well under a minute. */
const QUOTE_TTL = 600;

/** RelayRouter.payload: keccak256(abi.encode(swapToFeeAmount, relayerFee, finalRecipient)) >> 8. */
export function payloadOf(t: RelayTerms): bigint {
  const enc = encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'address' }], [t.swapToFeeAmount, t.relayerFee, t.finalRecipient]);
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
const now = () => Math.floor(Date.now() / 1000);

/** An error the route handler answers as a 400. */
const refused = (message: string) => Object.assign(new Error(message), { status: 400 });

const quoteKey = (payload: bigint | string) => `relay-quote:${payload}`;
const creditKey = (payload: bigint | string) => `relay-credit:${payload}`;

interface QuoteRecord {
  quote: RelayQuote;
  expires: number;
}

function kvGet<T>(key: string): T | undefined {
  const row = db().prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : undefined;
}
function kvSet(key: string, value: unknown) {
  db().prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}
const kvDelete = (key: string) => db().prepare('DELETE FROM kv WHERE key = ?').run(key);

/**
 * Quote a relayed withdrawal. With `recipient`, the router pays it `gas`
 * native (display units, "2" HBAR) and the rest of the withdrawal. With
 * `privateSend`, the quote is a fee withdrawal to the relayer that also pays
 * for one private send.
 */
export async function quoteRelay(opts: { recipient: Hex; gas?: string } | { privateSend: true }): Promise<RelayQuote> {
  const e = env();
  const { publicClient, relayer } = mistChain();
  const privateSend = 'privateSend' in opts;
  const gas = !privateSend && opts.gas ? parseUnits(opts.gas, e.nativeEvmDecimals) : 0n;
  const gasLimit = e.relay.gasLimit + (privateSend ? e.relay.privateSendGasLimit : 0n);
  const gasPrice = await publicClient.getGasPrice();
  const relayerFee = ceilDiv((gasLimit * gasPrice * BigInt(10_000 + e.relay.cutBps)) / 10_000n, weiPerUnit());
  const [totalIn, feeIn] = await Promise.all([tokenFor(relayerFee + gas), tokenFor(relayerFee)]);
  const terms: RelayTerms = {
    swapToFeeAmount: (totalIn * BigInt(10_000 + e.relay.slippageBps)) / 10_000n + 1n,
    relayerFee,
    finalRecipient: privateSend ? relayer.address : opts.recipient,
  };
  const payload = payloadOf(terms);
  const quote: RelayQuote = {
    router: e.relay.router,
    terms: { swapToFeeAmount: String(terms.swapToFeeAmount), relayerFee: String(relayerFee), finalRecipient: terms.finalRecipient },
    payload: String(payload),
    covers: privateSend ? 2 : 1,
    gasLimit: String(gasLimit),
    gasPrice: String(gasPrice),
    cutBps: e.relay.cutBps,
    feeNative: formatUnits(relayerFee, e.nativeEvmDecimals),
    gasNative: formatUnits(gas, e.nativeEvmDecimals),
    feeIn: String(feeIn),
    gasIn: String(totalIn - feeIn),
  };
  db()
    .prepare(`DELETE FROM kv WHERE key LIKE 'relay-quote:%' AND CAST(json_extract(value, '$.expires') AS INTEGER) < ?`)
    .run(now());
  kvSet(quoteKey(payload), { quote, expires: now() + QUOTE_TTL } satisfies QuoteRecord);
  return quote;
}

/**
 * Submit a `handleZkp` spend. A withdrawal to the router goes through
 * `RelayRouter.relay` under the terms its proof binds. A private send (no
 * withdrawal) goes straight to the Chamber, paid by the fee withdrawal whose
 * payload is `credit`.
 */
export async function relaySpend(data: Hex, credit?: string): Promise<SentTx> {
  const e = env();
  const { publicClient, relayer } = mistChain();
  const { functionName, args } = decodeFunctionData({ abi: coreAbi, data });
  if (functionName !== 'handleZkp') throw refused('The relayer only submits Chamber spends.');
  const [proof, input, commitments] = args as unknown as [readonly bigint[], readonly bigint[], readonly bigint[]];
  const withdrawn = input[6];
  const withdrawTo = input[9];
  const gasPrice = await publicClient.getGasPrice();

  let call: { to: Hex; data: Hex; gas: bigint; gasPrice: bigint };
  let onSent = () => {};
  if (withdrawn > 0n && withdrawTo === BigInt(e.relay.router)) {
    const record = kvGet<QuoteRecord>(quoteKey(input[10]));
    if (!record) throw refused('This withdrawal binds no terms this relayer quoted: quote the relay before proving.');
    const { quote } = record;
    const t = termsOf(quote);
    if (t.swapToFeeAmount > withdrawn) throw refused('The withdrawal is smaller than the amount it must swap for the relay fee.');
    call = {
      to: e.relay.router,
      data: encodeFunctionData({ abi: routerAbi, functionName: 'relay', args: [proof as never, input as never, commitments, t.swapToFeeAmount, t.relayerFee, t.finalRecipient] }),
      gas: e.relay.gasLimit,
      gasPrice,
    };
    onSent = () => {
      kvDelete(quoteKey(input[10]));
      if (quote.covers > 1) kvSet(creditKey(quote.payload), { at: now() });
    };
  } else if (withdrawn === 0n && credit && kvGet(creditKey(credit))) {
    call = { to: e.book.chamber, data, gas: e.relay.privateSendGasLimit, gasPrice };
    onSent = () => kvDelete(creditKey(credit));
  } else {
    throw refused('The relayer submits withdrawals through the RelayRouter, and private sends paid for by a fee withdrawal.');
  }
  // Simulate first: a failing proof costs the relayer nothing.
  await publicClient.call({ account: relayer, ...call }).catch((err) => {
    throw refused(`The spend would revert: ${(err as Error).message.split('\n')[0]}`);
  });
  const sent = await sendFrom(relayer, call);
  onSent();
  return sent;
}
