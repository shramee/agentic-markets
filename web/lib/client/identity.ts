// A MIST secret from a wallet signature over one fixed message: the wallet
// never reveals a key, and the same account gets the same MIST identity on
// every visit (wallets sign deterministically, RFC 6979).
import { concat, keccak256, toHex, type Hex } from 'viem';
import { privateKeyToAddress } from 'viem/accounts';

export const SEED_MESSAGE = 'MIST identity seed v1. Sign only on a MIST app you trust.';

export async function mistSecret(signMessage: (message: string) => Promise<Hex>): Promise<string> {
  const signature = await signMessage(SEED_MESSAGE);
  return (BigInt(keccak256(signature)) >> 8n).toString();
}

/** The console's key for this identity: the server stores only its hash, never the wallet. */
export function consoleKey(secret: string): string {
  return keccak256(concat([toHex('funded-agents/console/v1'), toHex(BigInt(secret), { size: 32 })])).slice(2);
}

/**
 * The Member key for this identity: the Ethereum key a human's Member name
 * resolves to. It comes from the MIST secret alone, so the name never points
 * at the main wallet.
 */
export function memberKey(secret: string): Hex {
  return keccak256(concat([toHex('funded-agents/member/v1'), toHex(BigInt(secret), { size: 32 })]));
}

export const memberAddress = (secret: string): Hex => privateKeyToAddress(memberKey(secret));
