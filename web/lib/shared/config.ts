import { defineChain, formatUnits, parseUnits, type Hex } from 'viem';

/** What the browser needs to know about the deployment. Served by the layout, never secret. */
export interface PublicConfig {
  chainId: number;
  chainName: string;
  rpcUrl: string;
  nativeSymbol: string;
  explorerUrl: string | null;
  startBlock: string;
  book: { chamber: Hex; registrar: Hex; reserve: Hex; token: Hex; verifier: Hex };
  /** The deployment's token, as its contract reports it. */
  token: TokenInfo;
  /** The ENS parent for agent subnames, or null when ENS is off. */
  ensParent: string | null;
  devWallet: boolean;
  /** Native gas bought for an agent when it is funded, in display units. */
  agentGas: string;
  /** The marketplace contracts on this chain, or null when they are not deployed. */
  market: { registry: Hex; escrow: Hex; committee: { account: string; address: Hex } | null } | null;
  /** Native gas bought for a one-time Customer key when it is funded, in display units. */
  customerGas: string;
  /** Where the MCP server runs from, and the API it calls. */
  mcp: { serverPath: string; apiUrl: string };
}

export interface TokenInfo {
  decimals: number;
  symbol: string;
}

/** "12.5" -> base units at `decimals`. Throws on malformed input. */
export const toUnits = (amount: string | number, decimals: number) => parseUnits(String(amount).trim(), decimals);
/** Base units -> "12.5". */
export const fromUnits = (units: bigint | number | string, decimals: number) => formatUnits(BigInt(units), decimals);

/** Base units -> "1,234.50" at the token's decimals. */
export const formatToken = (units: bigint | number | string, decimals: number, digits = 2) =>
  Number(formatUnits(BigInt(units), decimals)).toLocaleString(undefined, {
    minimumFractionDigits: Math.min(digits, decimals),
    maximumFractionDigits: decimals,
  });

export function chainOf(c: Pick<PublicConfig, 'chainId' | 'chainName' | 'rpcUrl' | 'nativeSymbol' | 'explorerUrl'>) {
  return defineChain({
    id: c.chainId,
    name: c.chainName,
    nativeCurrency: { name: c.nativeSymbol, symbol: c.nativeSymbol, decimals: 18 },
    rpcUrls: { default: { http: [c.rpcUrl] } },
    blockExplorers: c.explorerUrl ? { default: { name: 'Explorer', url: c.explorerUrl } } : undefined,
  });
}

export function txUrl(c: Pick<PublicConfig, 'explorerUrl'>, hash: string) {
  return c.explorerUrl ? `${c.explorerUrl}/tx/${hash}` : null;
}

export function addressUrl(c: Pick<PublicConfig, 'explorerUrl'>, address: string) {
  return c.explorerUrl ? `${c.explorerUrl}/address/${address}` : null;
}
