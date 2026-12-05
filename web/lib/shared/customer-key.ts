// One-time Customer keys. Each Job is funded and acted on by its own key,
// derived from the Customer's MIST secret and the key's index, so the app can
// re-derive every key the Customer ever used while the chain sees unrelated
// addresses.
import { concat, keccak256, parseUnits, toHex, type Hex } from 'viem';

/** The secp256k1 group order: a private key is in [1, N). */
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const DOMAIN = toHex('mist.market.customer.v1');

/** The private key of the Customer's `index`th one-time key. */
export function customerKey(secret: string | bigint, index: number): Hex {
  if (!Number.isSafeInteger(index) || index < 0) throw new Error('A Customer key index is a whole number from 0.');
  const h = BigInt(keccak256(concat([DOMAIN, toHex(BigInt(secret), { size: 32 }), toHex(index, { size: 32 })])));
  return toHex((h % (N - 1n)) + 1n, { size: 32 });
}

/**
 * Funding a Job takes two transactions from its key: approve, then fund. A key
 * that sent both is spent; a lower nonce means the key has not funded a Job
 * yet, and a hire can use it (resuming one that stopped part way).
 */
export const FUNDED_NONCE = 2;

/**
 * What a Job's withdrawal must still bring its key: the rest of the price,
 * and `gas` (native, display units) unless the key holds at least half of it.
 * Balances are as the RPC reports them, native in 18 decimals.
 */
export function fundingNeeded(price: bigint | number, held: { usdc: bigint; native: bigint }, gas: string) {
  const p = BigInt(price);
  const amount = held.usdc >= p ? 0n : p - held.usdc;
  const gasNeeded = held.native < parseUnits(gas, 18) / 2n;
  return { amount, gas: gasNeeded ? gas : '0', withdraw: amount > 0n || gasNeeded };
}
