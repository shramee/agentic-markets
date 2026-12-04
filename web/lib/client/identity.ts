// A MIST secret from a wallet signature over one fixed message: the wallet
// never reveals a key, and the same account gets the same MIST identity on
// every visit (wallets sign deterministically, RFC 6979).
import { concat, keccak256, toHex, type Hex } from 'viem';

export const SEED_MESSAGE = 'MIST identity seed v1. Sign only on a MIST app you trust.';

export async function mistSecret(signMessage: (message: string) => Promise<Hex>): Promise<string> {
  const signature = await signMessage(SEED_MESSAGE);
  return (BigInt(keccak256(signature)) >> 8n).toString();
}

/** The console's key for this identity: the server stores only its hash, never the wallet. */
export function consoleKey(secret: string): string {
  return keccak256(concat([toHex('funded-agents/console/v1'), toHex(BigInt(secret), { size: 32 })])).slice(2);
}
