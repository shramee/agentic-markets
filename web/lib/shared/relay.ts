import { toFunctionSelector, type Hex } from 'viem';

/**
 * Calls that carry their own authorization (a proof, a reserve signature), so
 * the relayer submits them and the user's address never signs them.
 */
export const RELAYED_SELECTORS = {
  handleZkp: toFunctionSelector('handleZkp(uint256[8],uint256[14],uint256[])'),
  registerUser: toFunctionSelector('registerUser(address,uint256,uint256,address,bytes)'),
} as const;

export function relayedCall(data: Hex): keyof typeof RELAYED_SELECTORS | null {
  const sel = data.slice(0, 10).toLowerCase();
  for (const [name, s] of Object.entries(RELAYED_SELECTORS)) if (s === sel) return name as keyof typeof RELAYED_SELECTORS;
  return null;
}
