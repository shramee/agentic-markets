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
  ensParent: string;
  devWallet: boolean;
  /** Where the MCP server runs from, and the API it calls. */
  mcp: { serverPath: string; apiUrl: string };
}

export const USDC_DECIMALS = 6;

/** "12.5" -> 12500000n. Throws on malformed input. */
export const toUnits = (usdc: string | number) => parseUnits(String(usdc).trim(), USDC_DECIMALS);
/** 12500000n -> "12.5". */
export const fromUnits = (units: bigint | number) => formatUnits(BigInt(units), USDC_DECIMALS);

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
